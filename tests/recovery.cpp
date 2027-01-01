// SPDX-License-Identifier: GPL-3.0-only
// In-process controller regression. Only the AP's effects are modeled.
// Only churn mode uses loopback sockets. No host clock or live state changes.
#include "memory-peer.hpp"
#include "churn.hpp"
#include "../tools/port-rehearsal.hpp"

namespace {
const string id = "02:00:00:00:00:01";
const string first = slot(1, 1), stale = slot(1, 2), added = slot(1, 3),
             foreign = slot(1, 4);
using Inventory = map<string, string>;
using Steps = vector<string>;

J network(const string &key, const string &ssid) {
  return {{"type", "wlan"}, {"profile", "default"}, {"slot", key},
          {"ssid", ssid}, {"key", "example-only"}};
}
Config config(J one, J two) {
  return Config(J::array({J{{"type", "controller"}, {"interface", "lo"}}, one, two}));
}

string step(const string &m) {
  if (u(m, 11) == 1) {
    auto k = slot(u(m, 20), u(m, 21));
    require(k != foreign, "unmanaged slot targeted");
    if (num(m, 16) == 1027) return "-" + k;
    require(num(m, 16) == 1024, "unexpected WLAN operation");
    return "+" + k;
  }
  require(u(m, 11) == 7, "unexpected command");
  if (num(m, 16) == 31) return "country" + to_string(u(m, 20));
  require(num(m, 16) == 37, "unexpected element");
  return to_string(num(m, 26));
}

void checkQueue(const Session &s, const Steps &expected) {
  Steps actual;
  for (const auto &m : s.q) actual.push_back(step(m));
  require(actual == expected, "unexpected queue");
}

void expect(Session &s, const Steps &expected) {
  checkQueue(s,expected);
  s.tick();
  require(s.sent && !s.q.empty(), "no outstanding command");
}

// Type 118 carries a second, compressed service list. Validate it
// independently of the individual WLAN frames, including slot numbering.
void checkWireless(const string &m, Inventory expected) {
  require(m.size() > 58, "short wireless payload");
  lzma_stream stream = LZMA_STREAM_INIT;
  require(lzma_alone_decoder(&stream, 1 << 20) == LZMA_OK, "LZMA decoder");
  uint8_t raw[66000];
  stream.next_in = reinterpret_cast<const uint8_t *>(m.data() + 58);
  stream.avail_in = m.size() - 58;
  stream.next_out = raw;
  stream.avail_out = sizeof raw;
  auto result = lzma_code(&stream, LZMA_FINISH);
  auto size = stream.total_out;
  lzma_end(&stream);
  require(result == LZMA_STREAM_END && size > 118, "invalid wireless payload");
  auto body = J::parse(raw + 118, raw + size);
  expected.erase(foreign);
  for (auto &row : body.at("wlan_serv")) {
    require(row.size() == 1, "bad service row");
    auto &service = *row.begin();
    int radio = number(val(service, "radio_id"), 1, 2);
    int index = number(val(service, "apIdx"), 0, 6);
    auto k = slot(radio, index + 1);
    // Type 118 percent-encodes SSIDs, while the WLAN frame carries bytes.
    string encoded = val(service, "ssid"), decoded;
    for (size_t pos = 0; pos < encoded.size(); ++pos) {
      if (encoded[pos] == '%') {
        require(pos+2 < encoded.size(), "short SSID escape");
        decoded += hexbin(encoded.substr(pos+1,2));
        pos += 2;
      } else decoded += encoded[pos];
    }
    require(expected.count(k) && expected.at(k) == decoded,
            "unexpected wireless service");
    expected.erase(k);
  }
  require(expected.empty(), "incomplete wireless service list");
}

void deliver(Inventory &ap, const string &m) {
  auto op = step(m);
  if (op == "118") checkWireless(m, ap);
  if (op[0] == '-') ap.erase(op.substr(1));
  if (op[0] == '+') ap[op.substr(1)] = m.substr(39, num(m, 18) - 19);
}

string replyFor(const string &frame, unsigned code) {
  bool wlan = u(frame, 11) == 1;
  return msg(wlan ? 2 : 8, u(frame, 12), tlv(33, word(code)), wlan);
}

void acknowledge(Controller &ac, Inventory &ap, unsigned code = 0, const string &peer = id) {
  auto &s = *ac.aps.at(peer).session;
  require(!s.q.empty() && s.sent, "ACK without command");
  const auto frame = s.q.front();
  auto reply = replyFor(frame,code);
  if (!code) deliver(ap, frame);
  auto pending = s.q.size();
  ac.control(peer, reply);
  ac.control(peer, reply); // duplicate, including after the last step
  require(s.q.size() == (code ? 0 : pending - 1), "wrong ACK progress");
}

void finish(Controller &ac, Inventory &ap, const string &peer = id) {
  auto &s = *ac.aps.at(peer).session;
  for (unsigned i = 0; i < 16 && !s.q.empty(); ++i) acknowledge(ac, ap, 0, peer);
  require(s.q.empty() && s.configured && s.provisionResult == "confirmed",
          "queue did not converge");
}

void matrix(const string &path, bool modern) {
  const Config cfg = config(network(first, "New"), network(added, "Added"));
  const auto before = config(network(first, "Old"), network(stale, "Retired"))
                          .merge({"default"}, id);
  const auto after = cfg.merge({"default"}, id);
  Steps prefix, suffix{"+" + first, "+" + added};
  if (modern) {
    prefix = {"country1", "country2"};
    suffix.push_back("118");
  }
  suffix.push_back("57");
  auto plan = [&](bool replace, bool remove) {
    Steps q = prefix;
    if (replace) q.push_back("-" + first);
    if (remove) q.push_back("-" + stale);
    q.insert(q.end(), suffix.begin(), suffix.end());
    return q;
  };
  const auto initial = plan(true, true);
  const Inventory target{{first, "New"}, {added, "Added"}, {foreign, "External"}};
  const set<string> owned{first, added};
  for (size_t cut = 0; cut < initial.size(); ++cut) {
    for (string fault : {"not-delivered", "lost-ack", "acked", "rejected", "timeout"}) {
      Inventory ap{{first, "Old"}, {stale, "Retired"}, {foreign, "External"}};
      // Only the terminal (second) delete releases ownership.
      const size_t completed = cut + (fault == "acked");
      bool remove = completed < prefix.size() + 2;
      try {
        fs::remove(path);
        {
          Controller ac(cfg, path, "");
          auto &a = ac.aps[id];
          a.info = {{"identity", id}, {"model", modern ? "TL-XAP3000GI-PoE" : "TL-AP306I-PoE"}};
          a.adopted = true;
          a.driver = modern ? "modern" : "legacy";
          if (modern) a.country = "CN";
          a.desired = "off";
          a.managed.slots = {first, stale};
          ac.save();
          auto &s = connectAP(ac, id);
          s.started = true;
          ac.apply(id, before, after, true);
          expect(s, initial);
          for (size_t i = 0; i < cut; ++i) acknowledge(ac, ap);
          if (fault == "acked") acknowledge(ac, ap);
          if (fault == "lost-ack") deliver(ap, s.q.front());
          if (fault == "rejected") acknowledge(ac, ap, 3);
          if (fault == "timeout") {
            const string original = s.q.front();
            for (int retry = 0; retry < 5; ++retry) {
              require(!s.q.empty() && s.q.front() == original, "retry changed frame");
              s.sent = nowSec() - 5;
              s.tick();
            }
          }
          if (fault == "rejected" || fault == "timeout")
            require(s.q.empty() && !s.configured &&
                    s.provisionResult == (fault == "timeout" ? "timed_out" : "failed") &&
                    s.provisionFailure.at("completed") == cut, "failure attribution");
        } // discard the controller with no shutdown checkpoint
        for (int pass = 0; pass < 2; ++pass) {
          Controller ac(cfg, path, "");
          auto &a = ac.aps.at(id);
          auto expected = owned;
          if (remove) expected.insert(stale);
          require(a.managed.slots == expected, "incorrect durable ownership");
          auto &s = connectAP(ac, id);
          ac.control(id, msg(9, 1));
          expect(s, plan(false, remove));
          finish(ac, ap);
          require(ap == target && a.managed.slots == owned, "wrong recovered WLANs");
          remove = false;
          if (!pass) {
            // Reapply in the same session as well as on a fresh rejoin.
            // No retired slot may reappear, even in the type 118 payload.
            ac.apply(id, {}, after, true);
            expect(s, plan(false, false));
            finish(ac, ap);
            require(ap == target && a.managed.slots == owned, "reapply changed state");
          }
        }
      } catch (const exception &e) {
        throw runtime_error(initial[cut] + " " + fault + " " + e.what());
      }
    }
  }
  cout << (modern ? "Modern" : "Legacy") << " recovery: " << initial.size()
       << " steps x 5 cases passed" << endl;
}

using churn::trigger;
using churn::TriggerRows;

void checkSources(const Session &s, unsigned radio, unsigned match, unsigned elsewhere,
                  unsigned unknown) {
  J device;
  s.neighbors.appendTo(device, nowSec());
  for (const auto &r : device.at("neighbor_reports"))
    if (r.at("element") == 88 && r.at("radio") == radio) {
      require(r.at("source_match") == match && r.at("source_elsewhere") == elsewhere &&
              r.at("source_unknown") == unknown && r.at("station_rows") == match+elsewhere+unknown,
              "incorrect trigger source counts");
      return;
    }
  throw runtime_error("missing trigger report");
}

// Drive policy time independently of the monotonic retransmission TTL.
void midnight(const string &path, bool modern) {
  constexpr time_t midnightUTC = 1704672000; // Monday, 2024-01-08
  const string one = "02:00:00:00:00:11", two = "02:00:00:00:00:12";
  auto settings = [&](string ssid, string permitted) {
    J rows = J::array({J{{"type","controller"},{"interface","lo"}}, network(first,"Base")});
    for (auto name : {"night", "alternate"}) {
      auto w = network(first, ssid);
      w["profile"] = name;
      w["schedule"] = "7@22:00-00:01";
      w["allow_mac"] = string(name) == "night" ? one : permitted;
      rows.push_back(w);
    }
    return Config(rows);
  };
  fs::remove(path);
  Controller ac(settings("Night",two),path,"");
  auto &a = ac.aps[id];
  a.info = {{"identity",id}};
  a.driver = modern ? "modern" : "legacy";
  a.adopted = true;
  a.minute = Window::current(midnightUTC-1);
  auto &s = connectAP(ac,id);
  s.started = true;
  Inventory ap{{first,"Base"},{foreign,"External"}};
  a.managed.slots.insert(first);
  auto assign = [&](string profile, time_t wall) {
    ac.call({{"method","assign"},{"identity",id},{"value",profile}},wall);
  };
  auto steps = [&](string op) {
    Steps q{op+stale};
    if (modern) q.push_back("118");
    expect(s,q);
  };
  assign("night",midnightUTC-1);
  steps("+");
  finish(ac,ap);
  require(ap.at(stale)=="Night", "profile did not relocate");
  auto join = [&](string addr, int index) {
    return tlv(37,word(0x12345678)+be(2)+tlv(2,be(256+index)+rawmac(addr)+word(-48)+word(0)));
  };
  // Neither a join earlier in this event nor a later approval on a
  // policy recheck may qualify a row at first receipt.
  const auto report = trigger(1, {{one,2},{two,2}});
  const auto mixed = msg(9,40,join(one,2)+report+join(two,2));
  auto decisions = [&](const string &request) {
    for (auto &cached : s.recent)
      if (cached.request == request) {
        vector<unsigned> codes;
        for (auto &[key,value] : fields(cached.response,16))
          if (key==37 && num(value,6)==4) codes.push_back(wide(value,18));
        return codes;
      }
    throw runtime_error("missing decision");
  };
  ac.control(id,mixed,midnightUTC-1);
  require(decisions(mixed)==vector<unsigned>{0,37},"initial admission");
  checkSources(s,1,0,0,2);
  ac.control(id,msg(9,41,join(one,1)),midnightUTC-1);
  auto gen = ac.clients.at(one).generation;
  auto stable = [&]() {
    return ac.clients.at(one).generation==gen && ac.clients.at(one).service==first;
  };
  ac.updateWindow(id,a,Window::current(midnightUTC),20);
  ac.control(id,mixed,midnightUTC);
  bool replaySafe = stable();
  assign("alternate",midnightUTC);
  require(s.q.empty(),"policy-only assignment rekeyed");
  ac.control(id,mixed,midnightUTC);
  require(decisions(mixed)==vector<unsigned>{37,0} && ac.clients.at(two).mapped,
          "replacement policy missed");
  checkSources(s,1,0,0,2);
  // A fresh report sees one on the base slot and two on the relocated slot.
  ac.control(id,msg(9,45,report),midnightUTC);
  checkSources(s,1,1,1,0);
  ac.reload(settings("Night",one),midnightUTC);
  ac.control(id,mixed,midnightUTC);
  require(s.q.empty() && decisions(mixed)==vector<unsigned>{0,37},"allowlist reload");
  bool editsSafe = stable();
  ac.control(id,mixed,midnightUTC);
  require(s.duplicates && s.recent.size()<=8,"missing retransmission cache");
  checkSources(s,1,1,1,0);
  // The first request for a third station was denied. A new successful
  // join elsewhere must win even if a later edit permits the old request.
  const string three = "02:00:00:00:00:13";
  auto delayed = msg(9,42,join(three,2));
  ac.control(id,delayed,midnightUTC+58);
  require(decisions(delayed)==vector<unsigned>{37},"missing initial decline");
  ac.control(id,msg(9,43,join(three,1)),midnightUTC+58);
  auto newer = ac.clients.at(three).generation;
  ac.reload(settings("Night",three),midnightUTC+59);
  ac.control(id,delayed,midnightUTC+59);
  require(decisions(delayed)==vector<unsigned>{0} && ac.clients.at(three).generation==newer &&
          ac.clients.at(three).service==first,"late approval stole newer join");
  const auto closing = msg(9,44,join(two,2)+join(three,2));
  ac.control(id,closing,midnightUTC+59);
  require(decisions(closing)==vector<unsigned>{37,0},"pre-close decisions");
  // A pending LED action spans closing time. Policy may change while it
  // drains, but a conflicting wire edit must leave the accepted state alone.
  s.start({ac.ledMsg("on")},"led");
  ac.updateWindow(id,a,Window::current(midnightUTC+60),21);
  require(a.scheduleRetry && s.q.size()==1,"closing not deferred");
  ac.reload(settings("Night",two),midnightUTC+60);
  bool rejected = false;
  try { ac.reload(settings("Replacement",one),midnightUTC+60); }
  catch (const runtime_error &) { rejected = true; }
  require(rejected && s.q.size()==1,"busy edit accepted");
  ac.control(id,closing,midnightUTC+60);
  require(decisions(closing)==vector<unsigned>{37,37},"busy AP admitted after close");
  acknowledge(ac,ap);
  // The next operation runs before another timer tick.
  if (modern) ac.reload(settings("Replacement",one),midnightUTC+60);
  else assign("night",midnightUTC+60);
  bool closed = !s.q.empty() && step(s.q.front())=="-"+stale &&
                s.q.size()==(modern ? 2u : 1u);
  cout << a.driver << " midnight: replay=" << replaySafe << " edits=" << editsSafe
       << " closing=" << closed << endl;
  require(replaySafe && editsSafe && closed,"midnight policy regression");
  steps("-");
  finish(ac,ap);
  require(!a.scheduleRetry && !ap.count(stale) && ap.at(first)=="Base" &&
          ap.at(foreign)=="External","wrong slot removed");
  ac.updateWindow(id,a,Window::current(midnightUTC+60),22);
  require(s.q.empty(),"duplicate scheduled deletion");
  // Confirmed on the base slot, but the reported slot has closed.
  ac.control(id,msg(9,46,join(one,1)),midnightUTC+60);
  require(ac.associations()["associations"].size()==1,"missing base association");
  ac.control(id,msg(9,47,report),midnightUTC+60);
  checkSources(s,1,0,0,2);
}

// Exercise the inventory and slot bounds without constructing 512 sessions.
// Even when every slot is interchangeable, each occurs exactly once.
void preflightScale() {
  auto cfg = config(network(first,"Shared"), network(stale,"Other"));
  auto net = cfg.merge({"default"},id).at(first);
  for (bool shared : {true,false}) {
    RoamingPreflight check;
    for (int device = 0; device < 512; ++device)
      for (int radio : {1,2})
        for (int wlan = 1; wlan <= 7; ++wlan) {
          if (!shared) net["key"] = "example-" + to_string(device) + slot(radio,wlan);
          check.add(device,slot(radio,wlan),net);
        }
    const auto result = check.result();
    const auto &groups = result.at("groups"), &issues = result.at("issues");
    if (shared)
      require(result.at("state")=="candidate" && issues.empty() &&
              groups.size()==1 && groups.front().size()==512*14,
              "shared service expanded into pairs");
    else
      require(result.at("state")=="no_match" && groups.empty() &&
              issues.size()==512*14 && issues.back().at("reason")=="security",
              "distinct settings collapsed into one service");
    const auto wire = result.dump();
    require(wire.size() < 512*1024 && wire.find("Shared")==string::npos &&
            wire.find("example-")==string::npos, "unbounded or private WLAN comparison");
  }
}

// One real controller tick fans out to four independent in-memory peers.
// Advance UTC across a short window without waiting or changing host time.
void fleet(const string &path) {
  constexpr time_t opens = 1704672000, closes = opens + 60;
  const string busy = "02:00:00:00:00:02", rejected = "02:00:00:00:00:03",
               lost = "02:00:00:00:00:04", client = "02:00:00:00:00:11";
  auto one = network(stale,"Night A"), two = network(added,"Night B");
  one["schedule"] = two["schedule"] = "1@00:00-00:01";
  Config cfg(J::array({J{{"type","controller"},{"interface","lo"}},
                       network(first,"Base"),one,two}));
  fs::remove(path);
  Controller ac(cfg,path,"");
  map<string,Inventory> inventory;
  const Inventory base{{first,"Base"},{foreign,"External"}};
  for (auto &key : {id,busy,rejected,lost}) {
    auto &a = ac.aps[key];
    a.info = {{"identity",key}};
    a.adopted = true;
    a.driver = key == id || key == rejected ? "modern" : "legacy";
    a.minute = Window::current(opens-1);
    a.managed.slots.insert(first);
    inventory[key] = base;
    auto &s = connectAP(ac,key);
    s.remote.ss_family = AF_INET;
    s.started = s.configured = true;
    s.provisionResult = "confirmed";
  }
  auto session = [&](const string &key) -> Session & { return *ac.aps.at(key).session; };
  // A managed reservation and a completed session with no observed set
  // for that slot cannot establish a pair.
  auto unconfirmed = ac.status(nullptr,0,opens-1).at("roaming_preflight");
  require(unconfirmed.at("state")=="unknown" && unconfirmed.at("groups").empty(),
          "missing slot evidence counted as confirmation");
  auto action = [&](const string &key, string op) {
    return ac.call({{"method",op},{"identity",key}},closes);
  };
  ac.station(busy,{Evidence::Join,client,1,1});
  auto original = ac.clients.at(client).generation;
  session(busy).start({ac.ledMsg("on")},"led");
  const long start = nowSec();
  ac.tick(opens,start);
  expect(session(busy),{"57"});
  require(ac.aps.at(busy).scheduleRetry,"busy peer skipped without deferral");
  for (auto &key : {id,rejected}) expect(session(key),{"+"+stale,"+"+added,"118"});
  expect(session(lost),{"+"+stale,"+"+added});
  finish(ac,inventory[id]);
  for (auto &key : {rejected,lost}) acknowledge(ac,inventory[key],0,key);
  // The last Legacy add reached the AP, but its ACK never arrived.
  deliver(inventory[lost],session(lost).q.front());
  ac.tick(closes,start+1);
  expect(session(id),{"-"+stale,"-"+added,"118"});
  require(!ac.aps.at(busy).scheduleRetry && session(busy).q.size()==1,
          "missed opening outlived its window");
  for (auto &key : {rejected,lost})
    require(ac.aps.at(key).scheduleRetry,"closing lost during queue");
  bool blocked = false;
  try { action(rejected,"reapply"); }
  catch (const runtime_error &e) { blocked = string(e.what())=="AP busy"; }
  require(blocked && ac.aps.at(rejected).scheduleRetry &&
          ac.aps.at(rejected).minute==Window::current(opens),"busy reapply lost deferral");
  acknowledge(ac,inventory[rejected],3,rejected);
  auto &timeout = session(lost);
  for (int n=0; n<5; ++n) {
    timeout.sent = nowSec()-5;
    timeout.tick();
  }
  require(timeout.provisionResult=="timed_out" &&
          session(rejected).provisionResult=="failed","failure attribution");
  acknowledge(ac,inventory[busy],0,busy);
  // Recovery can be requested between the last ACK and the next timer.
  auto state = action(id,"status");
  auto wire = J::parse(ac.statusLine(ControlPeers::limit,closes));
  bool plans = true, previews = true, queues = true;
  for (auto &key : {rejected,lost}) {
    auto &devices = state.at("devices");
    auto it = find_if(devices.begin(),devices.end(),[&](const J &d) {
      return d.at("identity")==key;
    });
    require(it!=devices.end() && it->at("recovery").at("ready"),"missing recovery");
    auto &plan = it->at("recovery");
    auto &row = wire.at("devices").at(size_t(it-devices.begin()));
    require(row.at("recovery")==plan && row.at("scheduled_off")==J::array({stale,added}) &&
            row.at("schedule_deferred")==true, "socket recovery mismatch");
    for (const auto &slot : row.at("reconciliation"))
      require(slot.at("desired")== (slot.at("slot")==first),"stale desired slot");
    plans &= plan.at("set")==J::array({first}) && plan.at("delete")==J::array({stale,added});
    auto preview = action(key,"preview");
    previews &= preview.at("commands").at(0).at("command")=="delete_wlan";
    action(key,"reapply");
    queues &= step(session(key).q.front())=="-"+stale;
  }
  cout << "Fleet closing: plans=" << plans << " previews=" << previews
       << " queues=" << queues << endl;
  require(plans && previews && queues,"recovery reopened expired WLANs");
  // One peer fails after its first removal. Other queues and the saved
  // removal checkpoint must remain independent.
  acknowledge(ac,inventory[id]);
  acknowledge(ac,inventory[id],3);
  require(!ac.aps.at(id).managed.slots.count(stale),"confirmed removal retained");
  action(id,"reapply");
  expect(session(id),{"-"+added,"+"+first,"118"});
  expect(session(rejected),{"-"+stale,"-"+added,"+"+first,"118"});
  expect(session(lost),{"-"+stale,"-"+added,"+"+first});
  Controller restored(cfg,path,"");
  require(restored.aps.at(id).managed.slots==set<string>{first,added} &&
          restored.aps.at(lost).managed.slots==set<string>{first,stale,added},
          "cross-peer checkpoint contamination");
  for (auto &key : {lost,id,rejected}) finish(ac,inventory[key],key);
  ac.tick(closes+1,start+2);
  for (auto &[key,a] : ac.aps)
    require(a.session->configured && a.session->q.empty() && !a.scheduleRetry &&
            a.managed.slots==set<string>{first} && inventory.at(key)==base,
            "fleet failed to converge");
  require(ac.clients.at(client).generation==original &&
          ac.associations().at("associations").size()==1,"unaffected client lost");
  // A second opening succeeds everywhere. A country edit just before
  // the closing tick must not replay the previous minute's services.
  constexpr time_t week = 7*86400;
  ac.tick(opens+week,start+3);
  for (auto &[key,a] : ac.aps) finish(ac,inventory[key],key);
  ac.call({{"method","country"},{"identity",id},{"value","CN"}},closes+week);
  expect(session(id),{"country1","country2","-"+stale,"-"+added,"+"+first,"118"});
  ac.tick(closes+week,start+4);
  for (auto &[key,a] : ac.aps) {
    finish(ac,inventory[key],key);
    require(inventory[key]==base && !a.scheduleRetry,"second closing mismatch");
  }
  cout << "Four-peer schedule recovery passed" << endl;
}

void restartFleet(const string &path) {
  constexpr time_t switchAt = 1704672060, closed = switchAt + 60;
  const string lost = "02:00:00:00:00:02", busy = "02:00:00:00:00:03",
               offline = "02:00:00:00:00:04", client = "02:00:00:00:00:11";
  auto old = network(stale,"Sunday"), brief = network(added,"Monday");
  old["schedule"] = "7@22:00-00:01";
  brief["schedule"] = "1@00:01-00:02";
  Config cfg(J::array({J{{"type","controller"},{"interface","lo"}},
                       network(first,"Base"),old,brief}));
  map<string,Inventory> inventory;
  auto modern = [&](const string &key) { return key == id || key == busy; };
  fs::remove(path);
  {
    Controller ac(cfg,path,"");
    for (auto &key : {id,lost,busy,offline}) {
      auto &a = ac.aps[key];
      a.info = {{"identity",key}};
      a.adopted = true;
      a.driver = modern(key) ? "modern" : "legacy";
      inventory[key][foreign] = "External-" + key;
      auto &s = connectAP(ac,key);
      s.remote.ss_family = AF_INET;
      ac.control(key,msg(9,1),switchAt-1);
      s.tick();
      finish(ac,inventory[key],key);
      require(inventory[key].at(stale)=="Sunday","missing Sunday service");
    }
    auto check = [&](time_t when) {
      auto result = ac.status(nullptr,0,when).at("roaming_preflight");
      require(J::parse(ac.statusLine(ControlPeers::limit,when)).at("roaming_preflight")==result,
              "socket preflight disagrees with controller");
      return result;
    };
    auto before = check(switchAt-1);
    require(before.at("state")=="candidate" && before.at("groups").size()==2 &&
            before.at("groups")[0].size()==4 && before.at("groups")[1].size()==4,
            "expected one group per shared service");
    for (const auto &row : before.at("issues"))
      require(row.at("reason")=="scheduled_off" && row.at("slot")==added,
              "closed service included in preflight");
    auto &last = ac.aps.at(offline).session->last;
    last = nowSec()-121;
    auto expired = check(switchAt-1);
    require(expired.at("groups")[0].size()==3 && expired.at("issues").back().at("reason")=="stale",
            "idle session retained before tick");
    ac.aps.at(offline).closeSession("offline");
    require(check(switchAt-1).at("groups")[1].size()==3,"disconnected peer retained");
    auto boundary = check(switchAt);
    require(boundary.at("state")=="unknown" && boundary.at("groups").empty() &&
            boundary.at("issues").front().at("reason")=="deferred",
            "comparison used a previous window before tick");
    ac.station(busy,{Evidence::Join,client,1,1});
    require(ac.associations().at("associations").size()==1,"missing pre-crash owner");
    auto &led = *ac.aps.at(busy).session;
    led.start({ac.ledMsg("on")},"led");
    ac.tick(switchAt);
    expect(led,{"57"});
    require(ac.aps.at(busy).scheduleRetry,"expected deferred transition");
    require(check(switchAt).at("groups").empty(),"deferred or pending peer retained");
    expect(*ac.aps.at(id).session,{"-"+stale,"+"+added,"118"});
    expect(*ac.aps.at(lost).session,{"-"+stale,"+"+added});
    for (auto &key : {id,lost}) acknowledge(ac,inventory[key],0,key);
    // Modern never receives its add. Legacy applies it without replying.
    deliver(inventory[lost],ac.aps.at(lost).session->q.front());
    require(!inventory[id].count(added) && inventory[lost].at(added)=="Monday",
            "expected divergent AP contents");
  } // No final save. The Monday service expires during downtime.

  for (int pass=0; pass<2; ++pass) {
    Controller ac(cfg,path,"");
    auto empty = [&] {
      require(ac.clients.empty() && ac.associations().at("associations").empty(),
              "stale ownership after restart");
    };
    empty();
    require(ac.aps.size()==4,"missing saved peer");
    for (auto &[key,a] : ac.aps) {
      set<string> owned{first};
      if (!pass) owned.insert(key==id || key==lost ? added : stale);
      require(!a.session && a.managed.slots==owned,"incorrect per-peer checkpoint");
    }
    // Leave the first two queues outstanding as later peers join.
    auto order = pass ? Steps{id,busy,offline,lost} : Steps{offline,lost,busy,id};
    time_t wall = closed + pass*60;
    for (auto &key : order) {
      auto &s = connectAP(ac,key);
      s.remote.ss_family = AF_INET;
      ac.control(key,msg(9,1),wall++);
      Steps plan;
      if (!pass) plan.push_back("-"+(key==id || key==lost ? added : stale));
      plan.push_back("+"+first);
      if (modern(key)) plan.push_back("118");
      expect(s,plan);
      empty();
    }
    require(ac.status(nullptr,0,wall).at("roaming_preflight").at("groups").empty(),
            "persistent checkpoint survived as a candidate");
    for (auto &key : {busy,lost,id,offline}) {
      finish(ac,inventory[key],key);
      empty();
    }
    ac.tick(wall);
    auto pairs = ac.status(nullptr,0,wall).at("roaming_preflight");
    require(pairs.at("groups").size()==1 && pairs.at("groups")[0].size()==4 &&
            pairs.at("issues").size()==8,"rejoined slots did not reflect current schedule");
    for (auto &[key,a] : ac.aps)
      require(a.managed.slots==set<string>{first} && !a.scheduleRetry &&
              a.session->q.empty() && a.minute==Window::current(wall) &&
              inventory.at(key)==Inventory{{first,"Base"},{foreign,"External-"+key}},
              "rejoin did not converge");
    ac.station(lost,{Evidence::Join,client,1,1});
    const auto bindings = ac.associations().at("associations");
    require(bindings.size()==1 && bindings.at(0).at("ap")==lost &&
            bindings.at(0).at("slot")==first && bindings.at(0).at("mac")==client,
            "fresh client bound to wrong AP or WLAN");
  }
  cout << "Four staggered rejoins across two restarts passed" << endl;
}

void absentDeletes(const string &path, bool modern) {
  auto base = network(first,"Base");
  J rows = J::array({J{{"type","controller"},{"interface","lo"}},base});
  Config reduced(rows);
  rows.push_back(network(stale,"Unsent"));
  rows.push_back(network(added,"Skipped"));
  fs::remove(path);
  Inventory ap{{foreign,"External"}};
  const Inventory expected{{foreign,"External"},{first,"Base"}};
  auto plan = [&](Steps steps) {
    if (modern) steps.push_back("118");
    return steps;
  };
  {
    Controller ac(Config(rows),path,"");
    auto &a = ac.aps[id];
    a.info = {{"identity",id}};
    a.adopted = true;
    a.driver = modern ? "modern" : "legacy";
    auto &s = connectAP(ac,id);
    s.remote.ss_family = AF_INET;
    ac.control(id,msg(9,1));
    expect(s,plan({"+"+first,"+"+stale,"+"+added}));
    acknowledge(ac,ap);
    // Drop the next frame before delivery and discard the controller.
    require(ap==expected,"unexpected initial inventory");
  }
  auto reject = [&](Controller &ac, const string &key, uint32_t code, int completed) {
    auto &a = ac.aps.at(id);
    auto &s = *a.session;
    require(!ap.count(key) && !s.q.empty() && step(s.q.front())=="-"+key,
            "expected absent slot removal");
    auto skipped = s.q.size()-1;
    acknowledge(ac,ap,code);
    auto d = ac.status().at("devices").at(0);
    require(s.provisionResult=="failed" && !s.configured && d.at("result_code")==code &&
            d.at("provision_failure")==J{{"step","delete"},{"slot",key},{"code",code},
                                         {"completed",completed},{"skipped",skipped}},
            "explicit delete rejection misreported");
    auto remove = key==stale ? J::array({stale,added}) : J::array({added});
    require(d.at("recovery")==J{{"ready",true},{"set",J::array({first})},{"delete",remove}} &&
            a.managed.slots.count(key) && ap==expected,"lost uncertain deletion");
    ac.tick();
    require(s.q.empty() && ac.associations().at("associations").empty(),
            "rejection started retry or published clients");
  };
  {
    Controller ac(reduced,path,"");
    auto &s = connectAP(ac,id);
    s.remote.ss_family = AF_INET;
    ac.control(id,msg(9,1));
    expect(s,plan({"-"+stale,"-"+added,"+"+first}));
    reject(ac,stale,3,0);
    ac.call({{"method","reapply"},{"identity",id}});
    expect(s,plan({"-"+stale,"-"+added,"+"+first}));
    acknowledge(ac,ap);
    reject(ac,added,0xfffffffeu,1); // Distinct from the local timeout sentinel.
  }
  {
    Controller ac(reduced,path,"");
    auto &a = ac.aps.at(id);
    require(a.managed.slots==set<string>{first,added},"wrong removal checkpoint");
    auto &s = connectAP(ac,id);
    s.remote.ss_family = AF_INET;
    ac.control(id,msg(9,1));
    expect(s,plan({"-"+added,"+"+first}));
    reject(ac,added,0xffffffffu,0);
    ac.reload(reduced);
    expect(s,plan({"-"+added,"+"+first}));
    finish(ac,ap);
    require(ap==expected && s.provisionFailure.is_null(),"retry failed to converge");
  }
  Controller restored(reduced,path,"");
  require(restored.aps.at(id).managed.slots==set<string>{first},"confirmed delete replayed");
  cout << (modern ? "Modern" : "Legacy") << " absent delete recovery passed" << endl;
}

Steps plan(bool modern, Steps steps) {
  if (modern) steps.push_back("118");
  return steps;
}

// All commands use one live session. Seed the boundary once, then let
// Session::start allocate every sequence, including skipped commands.
void reusedSlot(const string &path, bool modern) {
  const auto base = network(first,"Base");
  Config removed(J::array({J{{"type","controller"},{"interface","lo"}},base}));
  auto replacement = config(base,network(stale,"Replacement"));
  fs::remove(path);
  Controller ac(config(base,network(stale,"Original")),path,"");
  auto &a = ac.aps[id];
  a.info = {{"identity",id}};
  a.adopted = true;
  a.driver = modern ? "modern" : "legacy";
  auto &s = connectAP(ac,id);
  Inventory ap{{foreign,"External"}};
  ac.control(id,msg(9,1));
  const auto full = plan(modern,{"+"+first,"+"+stale});
  expect(s,full);
  finish(ac,ap);
  const string client = "02:00:00:00:00:11";
  ac.station(id,{Evidence::Join,client,1,2});
  auto owner = [&] {
    auto rows = ac.associations().at("associations");
    require(rows.size()==1 && rows[0].at("slot")==stale && rows[0].at("mac")==client,
            "missing client on reused slot");
    return rows.at(0);
  };
  const auto original = owner();
  auto owned = [&] {
    auto d = J::parse(ifstream(path)).at("devices").at(id);
    require(a.managed.slots==set<string>{first,stale} &&
            d.at("managed_slots")==a.managed.slots,"late ACK released slot");
  };
  s.nextSequence = 255;
  ac.reload(removed);
  expect(s,plan(modern,{"-"+stale}));
  auto deletion = s.q.front();
  require(u(deletion,12)==255 && (modern ? u(s.q.back(),12)==0 : s.nextSequence==0),
          "missing sequence rollover");
  const auto rejected = replyFor(deletion,3), success = replyFor(deletion,0);
  auto ignored = [&](const string &response) {
    auto pending = s.q;
    auto result = s.provisionResult;
    auto retries = s.retries;
    auto sent = s.sent;
    ac.control(id,response);
    ac.control(id,response);
    require(s.q==pending && s.provisionResult==result && s.retries==retries && s.sent==sent,
            "stale response changed pending command");
    owned();
  };
  auto unrelated = success;
  unrelated[8] = 1;
  ignored(unrelated);
  acknowledge(ac,ap,3);
  require(!s.configured && s.provisionResult=="failed" && ap.at(stale)=="Original",
          "rejected delete reported success");
  ignored(success);
  ac.reload(replacement);
  checkQueue(s,full);
  require(u(s.q.front(),12)==(modern ? 1 : 0),"wrong post-wrap sequence");
  ignored(replyFor(s.q.front(),0)); // Correct number, but nothing sent yet.
  expect(s,full);
  auto baseAck = replyFor(s.q.front(),0);
  ignored(rejected);
  acknowledge(ac,ap);
  auto set = s.q.front();
  require(step(set)=="+"+stale && u(set,12)!=255,"missing distinct replacement");
  ignored(baseAck);
  ignored(success);
  s.sent = nowSec()-5;
  s.tick();
  require(s.retries==1 && s.q.front()==set,"retry changed command");
  ignored(rejected);
  require(ac.associations().at("associations").empty(),"premature client mapping");
  finish(ac,ap);
  ac.station(id,{Evidence::Join,client,1,2});
  auto fresh = owner();
  ignored(rejected);
  ignored(success);
  ignored(replyFor(set,0));
  require(fresh.at("ssid")=="Replacement" && original.at("generation")!=fresh.at("generation") &&
          owner().at("generation")==fresh.at("generation"),"stale replacement binding");

  // Reach actual reuse through bounded, acknowledged LED commands. The
  // old delete and new set now have identical result-only responses.
  for (unsigned n=0; n<256 && s.nextSequence!=254; ++n) {
    s.start({ac.ledMsg("on")},"led");
    acknowledge(ac,ap);
  }
  ac.call({{"method","reapply"},{"identity",id}});
  expect(s,full);
  require(u(s.q.front(),12)==254,"failed to reach reuse");
  ignored(success);
  acknowledge(ac,ap);
  require(step(s.q.front())=="+"+stale && replyFor(s.q.front(),0)==success &&
          replyFor(s.q.front(),3)==rejected,"expected identical result-only responses");
  // Deliver and confirm the real set. Equality is not a replay defense.
  finish(ac,ap);
  owned();
  require(ap==Inventory{{first,"Base"},{stale,"Replacement"},{foreign,"External"}},
          "bad final inventory");
  cout << (modern ? "Modern" : "Legacy") << " WLAN wrap and reuse checks passed" << endl;
}

Session &join(Controller &ac, churn::Peer &p, const string &key, bool modern) {
  p.discover(ac,key,modern ? "TL-XAP3000GI-PoE" : "TL-AP306I-PoE");
  p.begin();
  p.establish(ac,key);
  p.send(ac,p.seal(msg(9,1)));
  return *ac.aps.at(key).session;
}

void adopt(Controller &ac, churn::Peer &p, const string &key, bool modern) {
  p.discover(ac,key,modern ? "TL-XAP3000GI-PoE" : "TL-AP306I-PoE");
  ac.call({{"method","adopt"},{"identity",key},{"value",modern ? "modern" : "legacy"}});
}

bool quiet(churn::Peer &p) {
  char byte;
  return recv(p.rx,&byte,1,MSG_DONTWAIT)<0 && (errno==EAGAIN || errno==EWOULDBLOCK);
}

// Keep the AP socket, but retire both DTLS peers. Each delayed datagram
// was written by the old client and is delivered exactly once, unchanged.
void retiredReply(const string &path, bool modern, unsigned code) {
  fs::remove(path);
  Config cfg(J::array({J{{"type","controller"},{"interface","lo"}},network(first,"Base")}));
  Controller ac(cfg,path,hexbin("7f000001"));
  churn::Peer p("127.0.0.2");
  adopt(ac,p,id,modern);
  auto &a = ac.aps.at(id);
  a.managed.slots = {first,stale};
  ac.save();
  auto saved = [&] { return J::parse(ifstream(path)).at("devices").at(id).at("managed_slots"); };
  const auto pending = plan(modern,{"-"+stale,"+"+first});
  auto &old = join(ac,p,id,modern);
  expect(old,pending);
  auto epoch = a.epoch;
  auto endpoint = old.remote;
  const auto reply = replyFor(old.q.front(),code);
  auto initial = p.seal(reply);
  auto retry = p.seal(reply);
  auto late = p.seal(reply);
  old.last = nowSec()-121;
  ac.tick();
  require(!a.session,"old session still present");

  auto &s = join(ac,p,id,modern);
  expect(s,pending);
  require(a.epoch>epoch && sameEndpoint(s.remote,endpoint) &&
          replyFor(s.q.front(),code)==reply,"missing cross-session overlap");
  const auto current = a.epoch;
  const auto queue = s.q;
  const auto result = s.provisionResult;
  const auto idle = nowSec()-30;
  s.last = idle;
  auto delay = [&](const string &packet) {
    auto sent = s.sent;
    auto retries = s.retries;
    p.drain(false);
    p.send(ac,packet);
    require(a.session.get()==&s && a.epoch==current && a.online() && quiet(p) &&
            s.last==idle && s.sent==sent && s.retries==retries && s.q==queue &&
            s.provisionResult==result && a.managed.slots==set<string>{first,stale} &&
            saved()==J::array({first,stale}),"retired reply affected pending delete");
  };
  delay(initial);
  s.sent = nowSec()-5;
  s.tick();
  require(s.retries==1 && s.q==queue && !quiet(p),"missing delete retry");
  delay(retry);
  Inventory ap{{first,"Base"},{stale,"Retired"},{foreign,"External"}};
  for (size_t left=queue.size(); left; --left) {
    auto frame = s.q.front();
    deliver(ap,frame);
    p.send(ac,p.seal(replyFor(frame,0)));
    require(a.session.get()==&s && s.q.size()==left-1 && s.last>idle && !s.retries &&
            a.managed.slots==set<string>{first} && saved()==J::array({first}),
            "current reply did not advance provisioning");
  }
  require(s.configured && s.provisionResult=="confirmed","replacement did not converge");
  const string client = "02:00:00:00:00:11";
  p.send(ac,p.seal(msg(9,8,tlv(37,word(0x12345678)+be(2)+
                          tlv(2,be(257)+rawmac(client)+word(-48)+word(0))))));
  auto bound = [&] {
    auto rows = ac.associations().at("associations");
    return rows.size()==1 && rows[0].at("mac")==client && rows[0].at("slot")==first;
  };
  require(bound(),"missing replacement client");
  auto sequence = ac.sequence;
  p.drain(false);
  s.last = idle;
  p.send(ac,late);
  require(a.session.get()==&s && a.epoch==current && a.online() && quiet(p) &&
          s.last==idle && s.configured && s.q.empty() && bound() && ac.sequence==sequence &&
          saved()==J::array({first}),"retired reply disturbed replacement binding");
  cout << (modern ? "Modern" : "Legacy") << " retired WLAN result " << code << " passed" << endl;
}

void fragmentedReport(const string &path, bool modern) {
  fs::remove(path);
  Config cfg(J::array({J{{"type","controller"},{"interface","lo"}},network(first,"Base")}));
  Controller ac(cfg,path,hexbin("7f000001"));
  churn::Peer p("127.0.0.2");
  adopt(ac,p,id,modern);
  auto &a = ac.aps.at(id);
  auto reconnect = [&]() -> Session & {
    auto &s = join(ac,p,id,modern);
    expect(s,plan(modern,{"+"+first}));
    Inventory ap;
    finish(ac,ap);
    p.drain(false);
    return s;
  };
  auto report = [](int seq, const string &client) {
    return msg(9,seq,tlv(37,word(0x12345678)+be(2)+
                      tlv(2,be(257)+rawmac(client)+word(-48)+word(0))));
  };
  // Split immediately before the station MAC. A mixed report would
  // still have a valid length, with the old sequence and the new MAC.
  auto part = [](const string &m, size_t offset, size_t n, int flags) {
    return m.substr(0,3)+byte1(flags)+be(321)+be(offset)+m.substr(8+offset,n);
  };
  auto send = [&](const string &m) { p.send(ac,p.seal(m)); };
  auto &old = reconnect();
  const auto epoch = a.epoch;
  const auto endpoint = old.remote;
  send(part(report(8,"02:00:00:00:00:11"),0,24,128));
  require(old.assembly.count==24 && quiet(p) && ac.clients.empty(),"missing partial report");
  old.last = nowSec()-121;
  ac.tick();
  require(!a.session,"partial session survived expiry");
  auto &s = reconnect();
  require(a.epoch>epoch && sameEndpoint(s.remote,endpoint),"fragment endpoint changed");
  const string client = "02:00:00:00:00:12";
  const auto fresh = report(9,client);
  const auto head = part(fresh,0,24,128), tail = part(fresh,24,string::npos,192);
  const auto sequence = ac.sequence;
  auto incomplete = [&](const string &piece) {
    send(piece);
    require(quiet(p) && ac.clients.empty() && ac.sequence==sequence,
            "incomplete report produced a reply or client");
  };
  incomplete(tail);
  incomplete(tail);
  require(s.assembly.count==tail.size()-8,"duplicate tail counted twice");
  send(head);
  auto rows = ac.associations().at("associations");
  require(!quiet(p) && quiet(p) && s.cached(fresh) && rows.size()==1 &&
          rows[0].at("mac")==client && rows[0].at("slot")==first,
          "fresh report did not complete exactly once");
  const auto bound = ac.sequence;
  send(head);
  send(head);
  require(quiet(p) && s.assembly.count==24,"duplicate head completed report");
  send(tail);
  require(!quiet(p) && quiet(p) && s.duplicates==1 && ac.sequence==bound,
          "whole report retry changed ownership");

  // Age the deadline without sleeping. Check both lazy and tick cleanup.
  send(head);
  s.assembly.until = nowSec();
  send(tail);
  require(quiet(p) && s.assembly.count==tail.size()-8,"expired head reused");
  s.assembly.until = nowSec();
  s.tick();
  require(s.assembly.id<0 && s.assembly.bytes.empty(),"expired tail retained");
  auto conflict = [&](const string &one, const string &two, const char *reason) {
    send(one);
    send(two);
    require(quiet(p) && s.assembly.id<0 && s.assembly.bytes.empty() &&
            ac.sequence==bound && ac.clients.size()==1,reason);
  };
  conflict(head,part(report(10,client),0,24,128),"conflicting overlap retained");
  conflict(tail,part(fresh,24,8,192),"contradictory final length retained");
  // The same bytes cannot both end the report and promise more data.
  const auto more = part(fresh,8,8,128), last = part(fresh,8,8,192);
  conflict(more,last,"final marker contradicted prior fragment");
  conflict(last,more,"non-final fragment contradicted prior end");
  conflict(head,part(fresh,24,string::npos,193),"mixed fragment headers accepted");
  conflict(part(fresh,24,string::npos,193),head,"mixed reverse headers accepted");
  send(tail);
  send(head);
  require(!quiet(p) && quiet(p) && s.duplicates==2 && ac.sequence==bound,
          "clean retry failed after conflicting fragments");
  cout << (modern ? "Modern" : "Legacy") << " fragmented reconnect passed" << endl;
}

// Exercise the production event parser with complete nested counts. The
// largest fixture is under 3 KiB and no real time or radio is involved.
void neighborBounds() {
  auto batch = [](int element, const string &body) {
    return EventBatch(msg(9, 1, tlv(37, word(0x12345678) + be(0) + tlv(element, body))),
                      [](const StationEvent &) -> bool { throw runtime_error("unexpected admission"); });
  };
  auto read = [](const NeighborReports &reports, long now) {
    J d = J::object();
    reports.appendTo(d, now);
    return d.value("neighbor_reports", J::array());
  };
  const string station = rawmac(id) + hexbin("018000");
  const string neighbor = rawmac(id) + byte1(42);
  const string trig = hexbin("01ffa0") + word(200);
  string stations;
  for (int i = 1; i < 200; ++i) stations += station + byte1(0);
  stations += station + byte1(12) + string(12 * 9, 'x');
  const string rrm = hexbin("1f030020");
  string neighbors;
  for (int i = 1; i < 32; ++i) neighbors += neighbor + byte1(0);
  neighbors += neighbor + byte1(255) + string(255 * 3, char(127));
  NeighborReports session;
  auto add = [&](int element, const string &body, long now, bool ok = true) {
    auto b = batch(element, body);
    require(b.rejected == !ok && b.events.empty() && b.results.empty() &&
            b.statistics.is_null() && !b.sync, "unexpected neighbor event effects");
    session.update(b.neighbors, now);
  };
  add(88, trig + stations, 100);
  add(93, rrm + neighbors, 101);
  auto rows = read(session, 101);
  require(rows.size() == 2 && rows[0]["station_rows"] == 200 &&
          rows[0]["source_match"] == 0 && rows[0]["source_elsewhere"] == 0 &&
          rows[0]["source_unknown"] == 200 && !rows[1].contains("source_unknown") &&
          rows[0]["observations"] == 12 && rows[0]["with_neighbors"] == 1 &&
          rows[0]["rssi_min"] == -128 && rows[0]["load_pct"].is_null() &&
          rows[1]["neighbor_rows"] == 32 && rows[1]["samples"] == 255 &&
          rows[1]["rssi_max"] == 127, "neighbor count limits");
  // Even correctly sized over-limit lists must not replace prior samples.
  add(88, trig.substr(0, 3) + word(201) + stations + station + byte1(0), 110, false);
  add(88, trig.substr(0, 3) + word(1) + station + byte1(13) + string(13 * 9, 'x'), 110, false);
  add(93, hexbin("1f030021") + neighbors + neighbor + byte1(0), 110, false);
  add(93, hexbin("20030000"), 110, false);
  for (int type : {88, 93}) {
    auto body = type == 88 ? hexbin("01ffa000000001") + station + byte1(1) + string(9, 'x')
                           : hexbin("1f030001") + neighbor + byte1(1) + string(3, 'x');
    for (size_t n = 0; n < body.size(); ++n) add(type, body.substr(0, n), 110, false);
    add(type, body + byte1(0), 110, false);
  }
  require(read(session, 101) == rows && read(session, 99).empty() &&
          read(session, 219)[0]["age"] == 119 && read(session, 220).size() == 1 &&
          read(session, 221).empty(), "neighbor freshness");
  // Each input keeps its own eight newest keys. Replacing the most recent
  // key at capacity must not evict another radio or the other report type.
  for (unsigned i = 0; i < 16; ++i) {
    add(88, byte1(i) + be(0) + word(0), 300);
    add(93, byte1(1) + byte1(i) + be(0), 300);
  }
  add(88, byte1(15) + be(0) + word(0), 301);
  rows = read(session, 301);
  require(rows.size() == 16 && rows[0]["radio"] == 8 && rows[1]["neighbor_type"] == 8 &&
          rows.back()["radio"] == 15 && rows.back()["age"] == 0 &&
          rows.back()["rssi_min"].is_null() && rows[1]["rssi_max"].is_null() &&
          rows[1]["samples"] == 0 && rows.back()["observations"] == 0,
          "unbounded or mixed neighbor reports");
  cout << "Neighbor telemetry bounds and expiry passed" << endl;
}

void triggerSources(const string &path) {
  const string one = "02:00:00:00:00:11", two = "02:00:00:00:00:12",
               sample = "02:00:00:00:00:13", unmapped = "02:00:00:00:00:14";
  // Identical SSIDs on two radios. Only the endpoint and confirmed
  // ownership qualify, even for a known client or a repeated station row.
  Controller ac(config(network(first,"Home"),network(slot(2,1),"Home")),path,"");
  auto &a = ac.aps[id];
  a.driver = "modern";
  auto &s = connectAP(ac,id);
  s.started = s.configured = true;
  ac.station(id,{Evidence::Join,one,1,1});
  ac.station(id,{Evidence::Join,two,2,1});
  ac.station(id,{Evidence::Sample,sample,1,1});
  ac.station(id,{Evidence::Join,unmapped,1,2});
  auto before = ac.sequence;
  require(ac.associations()["associations"].size()==2,"unexpected initial ownership");
  TriggerRows rows{{one,1},{two,1},{sample,1},{unmapped,1},{one,0},{two,2},{one,255}};
  rows.resize(200,{one,1});
  ac.control(id,msg(9,1,trigger(1,rows)));
  checkSources(s,1,194,1,5);
  ac.control(id,msg(9,2,trigger(2,{{one,1},{two,1}})+trigger(0,{{one,1}})));
  checkSources(s,2,1,1,0);
  checkSources(s,0,0,0,1);
  require(ac.sequence==before && ac.clients.size()==4 && !s.declined && !s.rejected &&
          s.q.empty() && s.recent.back().response==msg(10,2,tlv(33,word(0))),
          "trigger changed client state or reply");

  // Leave precedes the report on the wire, but both use pre-event ownership.
  const auto leave = tlv(37,word(0x12345678)+be(3)+tlv(3,be(257)+rawmac(one)));
  const auto report = trigger(1,{{one,1}});
  ac.control(id,msg(9,3,leave+report));
  checkSources(s,1,1,0,0);
  require(ac.clients.at(one).left && ac.sequence==before+1,"departure missing");
  ac.control(id,msg(9,4,report));
  checkSources(s,1,0,0,1);
  // A cached departure cannot replace the newer observation.
  ac.control(id,msg(9,3,leave+report));
  checkSources(s,1,0,0,1);
  require(ac.associations()["associations"].size()==1 && ac.sequence==before+1 &&
          !fs::exists(path),"trigger persisted or revived a departed client");
  // Moving to the exact same slot on another AP must still count as
  // elsewhere. A stale client row alone cannot qualify a closed owner.
  const string other = "02:00:00:00:00:02";
  auto &b = ac.aps[other];
  b.driver = "modern";
  auto &peer = connectAP(ac,other);
  peer.started = peer.configured = true;
  ac.station(other,{Evidence::Join,two,2,1});
  const auto old = trigger(2,{{two,1}});
  ac.control(id,msg(9,5,old));
  checkSources(s,2,0,1,0);
  require(ac.associations()["associations"].at(0)["ap"]==other,"same-slot move lost");
  b.closeSession("closed");
  require(ac.clients.at(two).mapped && ac.associations()["associations"].empty(),
          "closed owner fixture");
  ac.control(id,msg(9,6,old));
  checkSources(s,2,0,0,1);
  cout << "Trigger source comparison and departure passed" << endl;
}

// Send complete synthetic datagrams through discovery and DTLS dispatch.
// The low byte alone must never select a handler.
void dispatchTypes(const string &path, const string &driver, bool unsolicited = false) {
  fs::remove(path);
  Config cfg(J::array({J{{"type","controller"},{"interface","lo"}},network(first,"Base")}));
  Controller ac(cfg,path,hexbin("7f000001"));
  churn::Peer p("127.0.0.2");
  const string modelName = driver=="modern" ? "TL-XAP3000GI-PoE" : "TL-AP306I-PoE";
  const auto discovery = msg(1,1,tlv(20,byte1(0))+tlv(38,word(0)+tlv(4,rawmac(id)))+
                                tlv(37,"TL-OTHER"));
  auto collision = [](string frame, size_t offset) {
    frame[offset] = 1;
    return frame;
  };
  auto check = [&](bool pass, const char *label) {
    require(pass,driver+" dispatch mismatch: "+label);
  };
  p.send(ac,collision(discovery,8));
  check(ac.aps.empty() && !ac.requests && quiet(p),"unknown discovery");
  p.discover(ac,id,modelName);
  ac.call({{"method","adopt"},{"identity",id},{"value",driver}});
  p.discover(ac,id,modelName);
  p.drain(false);
  auto &ap = ac.aps.at(id);
  const int requests = ac.requests, responses = ac.responses;
  auto vendor = discovery;
  vendor.replace(8,4,word(0x0033dd01));
  p.send(ac,vendor);
  check(ap.info.at("model")==modelName && ac.requests==requests &&
        ac.responses==responses && quiet(p),"WLAN request mistaken for discovery");
  p.begin();
  p.establish(ac,id);
  auto &s = *ap.session;
  auto send = [&](const string &frame) { p.send(ac,p.seal(frame)); };
  auto valid = [&](const string &frame) {
    send(frame);
    require(!quiet(p),"missing valid control reply");
    p.drain(false);
  };
  p.drain(false);
  string joinReport;
  if (driver == "legacy") {
    // Exercise the textless discovery match and independent Join report
    // on the same loopback endpoint, with and without a reporting request.
    if (!unsolicited) ac.cfg.legacyReportAPs.insert(id);
    const auto board = word(0x12345678) + tlv(0,word(0x2a126218)) + tlv(4,rawmac(id));
    const auto build = be(1)+be(0)+be(9)+be(2020)+byte1(8)+byte1(12)+be(0)+be(2603);
    const auto desc = string(6,0)+word(0)+tlv(0,be(3)+be(0))+word(0)+tlv(1,build);
    const auto prefix = word(0x12345678)+be(0);
    p.send(ac,msg(1,2,tlv(20,byte1(0))+tlv(38,board)+tlv(39,desc)+
                      tlv(37,prefix+tlv(0,word(0)))+tlv(37,prefix+tlv(26,string(24,0)))));
    p.drain(false);
    check(ap.info.at("model")=="" && ap.info.at("discovery_model_hint")==panelHint,
          "textless Legacy panel");
    auto radio = hexbin("00040000");
    for (int limit : {7, 256, 22, 3})
      radio += byte1(radio.size() / 4) + byte1(2) + be(limit);
    auto panel = hexbin("01000300") + word(0x2a126218) + word(0) + word(1) +
                 byte1(7) + byte1(radio.size()) + radio;
    joinReport = tlv(37, word(0x12345678) + be(81) + tlv(81, panel));
  }
  for (int type : {3,5,11}) {
    auto frame = msg(type,type,type==11 ? tlv(32,hexbin("010100")) : type==3 ? joinReport : "");
    auto phase = s.phase;
    send(collision(frame,9));
    check(quiet(p) && s.phase==phase && s.observedRadios.empty(),"onboarding");
    valid(frame);
    check(s.reportsAfter.has_value() == (driver == "legacy" && type != 3),
          "panel configuration boundary");
    require(s.phase==(type==3 ? "join" : type==5 ? "configure" : "change_state"),
            "valid onboarding failed");
  }
  require(s.observedRadios.size()==1,"valid radio state missing");
  const auto echo = msg(13,7,tlv(37,word(0x12345678)+be(0)+tlv(56,word(1))));
  send(collision(echo,10));
  check(quiet(p) && ap.led.empty() && !s.started,"echo");
  valid(echo);
  require(ap.led=="on" && !s.started,"valid echo failed");
  const string client = "02:00:00:00:00:11";
  const auto event = msg(9,8,tlv(37,word(0x12345678)+be(2)+
                             tlv(2,be(257)+rawmac(client)+word(-48)+word(0))));
  send(collision(event,8));
  check(quiet(p) && ac.clients.empty() && !s.started && s.q.empty(),"event");
  valid(msg(9,9));
  require(s.started && s.phase=="run","valid event failed");
  auto signal = [&](int seq, int radio = 1, int type = 9) {
    valid(msg(type, seq, tlv(51,byte1(radio)+word(1)+rawmac(client)+byte1(-54))));
  };
  signal(21);
  check(ac.clients.empty(), "signal in Probe or before provisioning");
  if (driver!="probe") {
    Inventory inventory;
    expect(s,plan(driver=="modern",{"+"+first}));
    finish(ac,inventory);
    signal(22, 1, 13);
    check(ac.clients.empty(), "signal in echo");
    signal(23);
    auto reading = [&]() { return ac.status()["devices"][0]["stations"].at(0); };
    auto sample = reading();
    check(sample.at("slot_hint")==first && sample.at("ssid")=="" &&
          sample.at("slot")=="" && sample.at("reported_radio")==1 &&
          sample.at("rssi")==-54 && sample.at("mapped")==false &&
          ac.associations().at("associations").empty(), "display hint");
    auto confirmed = s.confirmedWlans;
    s.confirmedWlans.clear();
    check(!reading().contains("slot_hint"), "unconfirmed slot");
    s.confirmedWlans = confirmed;
    ac.configReload = {{"result","failed"}};
    check(!reading().contains("slot_hint"), "failed reload");
    ac.configReload = nullptr;
    ac.clients.at(client).heard = nowSec() - 120;
    ac.tick();
    check(ac.clients.empty(), "stale signal");
    signal(24, 2);
    check(!reading().contains("slot_hint"), "wrong radio");
    valid(event);
    check(!reading().contains("reported_radio"), "join supersedes signal");
    require(ac.associations().at("associations").size()==1,"missing live binding");
    auto &row = ac.clients.at(client);
    const auto seq = ac.sequence, owner = row.generation;
    row.heard = nowSec() - 100;
    const auto heard = row.heard;
    signal(25, 2);
    check(!row.radioPresence && row.heard == heard, "other radio renewed a binding");
    if (unsolicited) {
      // A panel can still send type 2 after a new Join with no reporting
      // request. Without opt-in, never extend a multi-WLAN assignment.
      check(s.panelReports == PanelReports::SingleWlan, "unrequested switch");
      auto boundary = s.reportsAfter;
      s.reportsAfter = owner;
      signal(39);
      check(!row.radioPresence, "earlier station generation");
      s.reportsAfter = boundary;
      s.confirmedWlans[added] = "Other";
      signal(40);
      check(!row.radioPresence, "ambiguous confirmed WLANs");
      s.confirmedWlans.erase(added);
      ap.managed.slots.insert(added);
      signal(41);
      check(!row.radioPresence, "ambiguous managed WLANs");
      ap.managed.slots.erase(added);
    }
    signal(26);
    if (driver == "legacy") {
      auto binding = ac.associations()["associations"].at(0);
      check(row.radioPresence && row.heard == heard && row.rssi == -54 &&
            binding.at("radio_presence_age") < 5 && binding.at("age") >= 100 &&
            reading().at("radio_presence_age") < 5 && reading().at("element") == 2 &&
            row.generation == owner && !row.moves && ac.sequence == seq, "radio presence");
      // Advance the original slot report past expiry. Only a fresh, separate
      // radio observation should keep the same generation alive.
      row.heard = nowSec() - 149;
      row.signalAt = nowSec() - 29;
      const auto recent = row.signalAt;
      signal(26); // identical retry
      valid(msg(9,27,tlv(51,byte1(1)+word(0))));
      valid(msg(9,28,tlv(51,byte1(1)+word(1)+rawmac(client)+byte1(-96))));
      s.confirmedWlans.clear();
      signal(29);
      s.confirmedWlans = confirmed;
      ac.tick();
      check(row.confirmed() && row.signalAt == recent && ac.sequence == seq,
            "empty, invalid, unconfirmed or duplicate report renewed a binding");
      signal(30);
      check(row.signalAt > recent && row.generation == owner && ac.sequence == seq,
            "periodic presence lost");
      if (unsolicited) {
        // Advance report ages locally without waiting or changing the
        // system clock. No second association or watch event is expected.
        int nextSignal = 42;
        for (int age : {179, 209, 239}) {
          row.heard = nowSec() - age;
          row.signalAt = nowSec() - 30;
          ac.tick();
          signal(nextSignal++);
          auto active = ac.associations().at("associations").at(0);
          check(active.at("age") >= age && active.at("radio_presence_age") < 5 &&
                active.at("generation") == owner && active.at("slot") == first &&
                reading().at("mapped") == true && ac.sequence == seq,
                "single-WLAN binding expired or moved");
        }
      }
      row.signalAt = nowSec() - 120;
      signal(31);
      ac.tick();
      check(!row.confirmed() && ac.associations()["associations"].empty(),
            "late report revived an expired binding");
      auto joinAgain = [&](int n) {
        auto frame = event;
        frame[12] = n;
        valid(frame);
        check(row.confirmed() && !row.radioPresence, "fresh join retained radio presence");
      };
      joinAgain(32);
      signal(33);
      valid(msg(9,34,tlv(37,word(0x12345678)+be(3)+tlv(3,be(257)+rawmac(client)))));
      signal(35);
      check(!row.confirmed() && ac.associations()["associations"].empty(),
            "radio observation revived a departure");
      joinAgain(36);
      if (unsolicited) {
        // A later generic discovery invalidates the exact panel match.
        p.discover(ac,id,modelName);
        p.drain(false);
      } else {
        ac.cfg.legacyReportAPs.clear();
      }
      signal(37);
      check(!row.radioPresence, unsolicited ? "superseded profile" : "opt-out ignored");
    } else {
      check(!row.radioPresence && row.heard == heard && row.rssi == -48,
            "unexpected radio presence");
    }
    ac.call({{"method","led"},{"identity",id},{"value","on"}});
    require(!s.q.empty(),"missing pending command");
  }
  p.drain(false);
  auto queue = s.q;
  auto sequence = ac.sequence;
  send(collision(msg(18,10),10));
  check(s.last && s.q==queue && ac.sequence==sequence && quiet(p) &&
        ac.associations().at("associations").size()==(driver=="probe" ? 0u : 1u),
        "reset");
  send(msg(18,11));
  require(!s.last && s.q.empty() && ac.associations().at("associations").empty(),
          "valid reset failed");
  cout << driver << (unsolicited ? " unsolicited reports" : "") << " full control type dispatch passed" << endl;
}

// Branch from the same crash snapshot with a newer external configuration.
// A reuses its unsent reservation. B drops its unsent and retired slots.
void downtimeEdit(const string &path, bool modernA, const string &other,
                  const Config &latest, Inventory ia, Inventory ib) {
  auto saved = [&] { return J::parse(ifstream(path)).at("devices"); };
  auto staged = saved();
  Controller ac(latest,path,hexbin("7f000001"));
  churn::Peer a("127.0.0.2"), b("127.0.0.3");
  const Inventory targetA{{first,"Base"},{added,"Latest A"},{foreign,"External A"}};
  const Inventory targetB{{first,"Base"},{foreign,"External B"}};
  const auto qa = plan(modernA,{"-"+stale,"+"+first,"+"+added});
  const auto qb = plan(!modernA,{"-"+stale,"-"+added,"+"+first});
  auto preview = [&](const string &key, const Steps &expected, const Inventory &target) {
    auto result = ac.call({{"method","preview"},{"identity",key}});
    Steps actual;
    for (const auto &row : result.at("commands")) {
      auto op = row.at("command");
      if (op=="delete_wlan") actual.push_back("-"+val(row,"slot"));
      else if (op=="wlan") {
        auto k = val(row,"slot");
        require(row.at("ssid")==target.at(k),"obsolete preview SSID");
        actual.push_back("+"+k);
      } else {
        require(op=="wireless" && row.at("element")==118,"unexpected preview command");
        actual.push_back("118");
      }
    }
    require(actual==expected,"wrong downtime preview");
  };
  // Check even the skipped tail of a rejected queue. Decode the compressed
  // document against the latest targets independently of the WLAN frames.
  auto queued = [&](Session &s, const Steps &expected, const Inventory &target) {
    expect(s,expected);
    for (const auto &frame : s.q) {
      auto op = step(frame);
      if (op=="118") checkWireless(frame,target);
      if (op[0]=='+')
        require(frame.substr(39,num(frame,18)-19)==target.at(op.substr(1)),
                "obsolete WLAN command");
    }
  };
  preview(id,qa,targetA);
  preview(other,qb,targetB);
  auto &sb = join(ac,b,other,!modernA);
  queued(sb,qb,targetB);
  require(!ib.count(stale),"dropped reservation already installed");
  acknowledge(ac,ib,3,other); // Generic rejection, no inferred absence code.
  auto devices = ac.status().at("devices");
  auto &failed = devices.at(1);
  require(failed.at("identity")==other && failed.at("provision_status")=="failed" &&
          failed.at("provision_failure").at("slot")==stale &&
          failed.at("recovery").at("delete")==J::array({stale,added}) &&
          failed.at("recovery").at("set")==J::array({first}) &&
          !sb.configured && sb.q.empty() && saved()==staged &&
          !ac.aps.at(id).session && ac.clients.empty(),"rejection consumed pending slots");
  b.drain(false);
  auto &sa = join(ac,a,id,modernA);
  queued(sa,qa,targetA);
  finish(ac,ia);
  staged.at(id)["managed_slots"] = J::array({first,added});
  require(saved()==staged && ia==targetA && ib.at(added)=="Old B" &&
          quiet(b) && sb.provisionResult=="failed" && ac.clients.empty() &&
          ac.associations().at("associations").empty(),"A did not recover independently");

  // A former B client now joins A's reused slot. B's retry must leave it there.
  const string client = "02:00:00:00:00:12";
  ac.station(id,{Evidence::Join,client,1,3});
  auto binding = [&] {
    auto rows = ac.associations().at("associations");
    require(rows.size()==1 && rows[0].at("mac")==client && rows[0].at("ap")==id &&
            rows[0].at("slot")==added && rows[0].at("ssid")=="Latest A","stale client mapping");
    return rows[0].at("generation");
  };
  auto generation = binding();
  a.drain(false);
  preview(other,qb,targetB);
  ac.call({{"method","reapply"},{"identity",other}});
  queued(sb,qb,targetB);
  acknowledge(ac,ib,0,other);
  staged.at(other)["managed_slots"] = J::array({first,added});
  require(saved()==staged && binding()==generation,"wrong reservation released");
  finish(ac,ib,other);
  staged.at(other)["managed_slots"] = J::array({first});
  require(quiet(a) && saved()==staged && ia==targetA && ib==targetB &&
          sb.provisionFailure.is_null(),"downtime recovery diverged");
  b.drain(false);
  ac.reload(latest);
  ac.tick();
  require(quiet(a) && quiet(b) && sa.q.empty() && sb.q.empty() &&
          saved()==staged && binding()==generation,"identical reload disturbed recovery");
  cout << (modernA ? "Modern/Legacy" : "Legacy/Modern") << " downtime edit passed" << endl;
}

// One shared write retires both profiles and reserves opposite slots.
void sharedReload(const string &path, bool modernA) {
  const string other = "02:00:00:00:00:02";
  auto left = network(stale,"Old A"), right = network(added,"Old B");
  left["profile"] = "left";
  right["profile"] = "right";
  const J controller{{"type","controller"},{"interface","lo"}};
  Config original(J::array({controller,network(first,"Base"),left,right}));
  auto x = network(added,"New A"), y = network(stale,"New B");
  x["aps"] = id;
  y["aps"] = other;
  auto settings = controller;
  settings["persist_history"] = 1;
  Config next(J::array({settings,network(first,"Base"),x,y}));
  fs::remove(path);
  Inventory ia{{foreign,"External A"}}, ib{{foreign,"External B"}};
  auto bytes = [&] {
    ifstream file(path);
    require(file.good(),"missing shared state");
    return string(istreambuf_iterator<char>(file),{});
  };
  auto saved = [&] { return J::parse(bytes()).at("devices"); };
  auto run = [&](bool interrupt) {
    Controller ac(original,path,hexbin("7f000001"));
    churn::Peer a("127.0.0.2"), b("127.0.0.3");
    auto setup = [&](churn::Peer &peer, const string &key, bool modern,
                     const string &profile, Inventory &inventory, int index) -> Session & {
      adopt(ac,peer,key,modern);
      ac.call({{"method","assign"},{"identity",key},{"value",profile}});
      auto &s = join(ac,peer,key,modern);
      expect(s,plan(modern,{"+"+first,"+"+slot(1,index)}));
      finish(ac,inventory,key);
      auto client = index==2 ? "02:00:00:00:00:11" : "02:00:00:00:00:12";
      peer.send(ac,peer.seal(msg(9,4,tlv(37,word(0x12345678)+be(2)+
          tlv(2,be(256+index)+rawmac(client)+word(-48)+word(0))))));
      peer.drain(false);
      return s;
    };
    auto &sa = setup(a,id,modernA,"left",ia,2);
    auto &sb = setup(b,other,!modernA,"right",ib,3);
    auto bindings = [&] {
      auto state = ac.associations();
      for (auto &row : state.at("associations")) row.erase("age");
      return state;
    };
    const auto before = bytes();
    const auto live = bindings();
    require(live.at("associations").size()==2,"missing pre-reload clients");
    const auto seqA = sa.nextSequence, seqB = sb.nextSequence;
    if (!interrupt) for (bool flush : {false,true}) {
      if (flush) {
        if (!fs::exists("/dev/full")) continue;
        fs::create_symlink("/dev/full",path+".new");
      } else require(fs::create_directory(path+".new"),"cannot block state save");
      bool failed = false;
      try { ac.reload(next); }
      catch (const runtime_error &e) { failed = string(e.what())=="Cannot persist "+path; }
      if (!flush) fs::remove(path+".new");
      require(failed && bytes()==before && !fs::exists(path+".new"),"failed reload wrote state");
      ac.tick();
      require(quiet(a) && quiet(b) && sa.q.empty() && sb.q.empty() &&
              sa.nextSequence==seqA && sb.nextSequence==seqB && sa.configured && sb.configured,
              "failed reload published commands");
      const auto devices = J::parse(before).at("devices");
      for (auto &[key,ap] : ac.aps) {
        const auto &d = devices.at(key);
        require(d.at("profiles")==ap.profiles && d.at("managed_slots")==ap.managed.slots &&
                d.at("managed_wireless")==ap.managed.wireless &&
                ac.cfg.merge(ap.profiles,key)==original.merge(ap.profiles,key),
                "failed reload leaked profile or slot changes");
      }
      require(!ac.history.persistent && bindings()==live,"failed reload changed live state");
    }
    ac.reload(next);
    auto staged = saved();
    for (auto &key : {id,other})
      require(staged.at(key).at("profiles")==J::array({"default"}) &&
              staged.at(key).at("managed_slots")==J::array({first,stale,added}),
              "incomplete shared reservation");
    require(quiet(a) && quiet(b) && ac.history.persistent &&
            bindings().at("associations").empty(),"unexpected state before first send");
    if (interrupt) {
      // Inspect without ticking. Neither AP may see the committed edit.
      checkQueue(sa,plan(modernA,{"-"+stale,"+"+added}));
      checkQueue(sb,plan(!modernA,{"-"+added,"+"+stale}));
      require(!sa.sent && !sb.sent,"reload sent before crash");
      return bytes();
    }
    expect(sa,plan(modernA,{"-"+stale,"+"+added}));
    expect(sb,plan(!modernA,{"-"+added,"+"+stale}));
    finish(ac,ib,other);
    staged.at(other)["managed_slots"] = J::array({first,stale});
    require(saved()==staged,"B completion released A's reservation");
    finish(ac,ia);
    staged.at(id)["managed_slots"] = J::array({first,added});
    require(saved()==staged,"reload retry did not converge");
    ac.reload(next);
    require(sa.q.empty() && sb.q.empty() && saved()==staged,"duplicate reload replayed commands");
    return bytes();
  };
  auto converged = [&] {
    require(ia==Inventory{{first,"Base"},{added,"New A"},{foreign,"External A"}} &&
            ib==Inventory{{first,"Base"},{stale,"New B"},{foreign,"External B"}},
            "wrong recovered inventories");
  };
  run(false);
  converged();
  cout << (modernA ? "Modern/Legacy" : "Legacy/Modern") << " shared reload rollback passed" << endl;

  // A fresh run stops at the shared commit. Only the inventories, state
  // file and externally supplied configuration survive the controller.
  fs::remove(path);
  ia = {{foreign,"External A"}};
  ib = {{foreign,"External B"}};
  const auto committed = run(true);
  const Inventory oldB{{first,"Base"},{added,"Old B"},{foreign,"External B"}};
  require(bytes()==committed && ia==Inventory{{first,"Base"},{stale,"Old A"},{foreign,"External A"}} &&
          ib==oldB,"shutdown changed the crash fixture");
  const auto branch = path+".edited";
  fs::copy_file(path,branch,fs::copy_options::overwrite_existing);
  auto revised = x;
  revised["ssid"] = "Latest A";
  Config latest(J::array({settings,network(first,"Base"),revised}));
  downtimeEdit(branch,modernA,other,latest,ia,ib);

  Controller restored(next,path,hexbin("7f000001"));
  churn::Peer a("127.0.0.2"), b("127.0.0.3");
  auto noClients = [&] {
    require(restored.clients.empty() && restored.associations().at("associations").empty(),
            "client ownership resurrected after reload");
  };
  noClients();
  auto staged = J::parse(committed).at("devices");
  auto &sa = join(restored,a,id,modernA);
  expect(sa,plan(modernA,{"-"+stale,"+"+first,"+"+added}));
  finish(restored,ia);
  noClients();
  staged.at(id)["managed_slots"] = J::array({first,added});
  const auto &offline = restored.aps.at(other);
  require(!offline.session && offline.managed.slots==set<string>{first,stale,added} &&
          ib==oldB && saved()==staged,"A completion lost offline B's reservation");
  a.drain(false);
  auto &sb = join(restored,b,other,!modernA);
  expect(sb,plan(!modernA,{"-"+added,"+"+first,"+"+stale}));
  finish(restored,ib,other);
  staged.at(other)["managed_slots"] = J::array({first,stale});
  require(saved()==staged && quiet(a),"B recovery disturbed A");
  converged();
  noClients();
  b.drain(false);
  restored.reload(next);
  restored.tick();
  require(sa.configured && sb.configured && sa.q.empty() && sb.q.empty() &&
          quiet(a) && quiet(b) && saved()==staged,"post-restart reload replayed commands");
  noClients();
  cout << (modernA ? "Modern/Legacy" : "Legacy/Modern") << " pre-send restart passed" << endl;
}

// Use packet dispatch for the failing ACK so the normal session teardown
// runs. The AP inventories survive both controller instances.
void sharedCheckpoint(const string &path, bool modernA) {
  const string other = "02:00:00:00:00:02", ca = "02:00:00:00:00:11",
               cb = "02:00:00:00:00:12";
  auto old1 = network(stale,"Retired"), old2 = network(added,"Temporary");
  old1["profile"] = old2["profile"] = "old";
  auto extra = network(added,"Office");
  extra["profile"] = "office";
  Config cfg(J::array({J{{"type","controller"},{"interface","lo"}},
                       network(first,"Base"),old1,old2,extra}));
  Inventory left{{foreign,"External A"}}, right{{foreign,"External B"}};
  const Inventory targetA{{first,"Base"},{foreign,"External A"}};
  const Inventory targetB{{first,"Base"},{added,"Office"},{foreign,"External B"}};
  auto saved = [&] { return J::parse(ifstream(path)).at("devices"); };
  auto onlyB = [&](Controller &ac, const string &service) {
    auto rows = ac.associations().at("associations");
    require(rows.size()==1 && rows[0].at("ap")==other && rows[0].at("mac")==cb &&
            rows[0].at("slot")==service,"cross-AP client ownership");
    return rows[0].at("generation");
  };
  fs::remove(path);
  J checkpoint;
  {
    Controller ac(cfg,path,hexbin("7f000001"));
    churn::Peer a("127.0.0.2"), b("127.0.0.3");
    adopt(ac,a,id,modernA);
    adopt(ac,b,other,!modernA);
    ac.call({{"method","assign"},{"identity",id},{"value","old"}});
    auto &sa = join(ac,a,id,modernA);
    expect(sa,plan(modernA,{"+"+first,"+"+stale,"+"+added}));
    finish(ac,left);
    auto &sb = join(ac,b,other,!modernA);
    expect(sb,plan(!modernA,{"+"+first}));
    finish(ac,right,other);
    ac.station(id,{Evidence::Join,ca,1,3});
    ac.station(other,{Evidence::Join,cb,1,1});
    require(ac.associations().at("associations").size()==2,"missing initial clients");
    ac.call({{"method","assign"},{"identity",id},{"value",""}});
    expect(sa,plan(modernA,{"-"+stale,"-"+added}));
    acknowledge(ac,left);
    auto before = saved();
    require(before.at(id).at("managed_slots")==J::array({first,added}) &&
            before.at(id).at("profiles")==J::array({"default"}),"wrong initial checkpoint");
    auto generation = onlyB(ac,first);
    auto frame = sa.q.front();
    deliver(left,frame);
    require(fs::create_directory(path+".new"),"cannot block checkpoint");
    bool failed = false;
    try {
      a.send(ac,a.seal(msg(2,u(frame,12),tlv(33,word(0)),true)));
    } catch (const runtime_error &e) {
      failed = string(e.what())=="Cannot persist "+path;
    }
    fs::remove(path+".new");
    require(failed && !ac.aps.at(id).session && left==targetA && saved()==before &&
            onlyB(ac,first)==generation,"failed checkpoint affected peer");
    ac.call({{"method","assign"},{"identity",other},{"value","office"}});
    checkpoint = saved();
    require(checkpoint.size()==2 && checkpoint.at(id)==before.at(id) &&
            checkpoint.at(other).at("profiles")==J::array({"default","office"}) &&
            checkpoint.at(other).at("managed_slots")==J::array({first,added}),
            "B commit lost A removal or B assignment");
    expect(sb,plan(!modernA,{"+"+added}));
    finish(ac,right,other);
    require(saved()==checkpoint && right==targetB,"unexpected pre-restart state");
  } // Reconstruct directly from B's commit, without a shutdown save.
  {
    Controller ac(cfg,path,hexbin("7f000001"));
    churn::Peer a("127.0.0.2"), b("127.0.0.3");
    require(ac.clients.empty() && saved()==checkpoint,"unexpected state on restart");
    require(ac.aps.at(id).profiles==Steps{"default"} &&
            ac.aps.at(other).profiles==Steps{"default","office"},"profile isolation lost");
    auto &sb = join(ac,b,other,!modernA);
    expect(sb,plan(!modernA,{"+"+first,"+"+added}));
    finish(ac,right,other);
    ac.station(other,{Evidence::Join,cb,1,3});
    auto generation = onlyB(ac,added);
    auto &sa = join(ac,a,id,modernA);
    auto recovery = plan(modernA,{"-"+added,"+"+first});
    expect(sa,recovery);
    acknowledge(ac,left,3);
    auto devices = ac.status().at("devices");
    require(devices.size()==2 && devices[0].at("identity")==id &&
            devices[1].at("identity")==other && devices[0].at("recovery").at("ready") &&
            devices[0].at("recovery").at("set")==J::array({first}) &&
            devices[0].at("recovery").at("delete")==J::array({added}) &&
            !devices[1].contains("recovery") && saved()==checkpoint &&
            onlyB(ac,added)==generation,"A rejection affected B");
    ac.call({{"method","reapply"},{"identity",id}});
    expect(sa,recovery);
    acknowledge(ac,left);
    checkpoint.at(id)["managed_slots"] = J::array({first});
    require(saved()==checkpoint,"A checkpoint changed B");
    finish(ac,left);
    require(onlyB(ac,added)==generation && sb.configured && sb.q.empty() &&
            left==targetA && right==targetB && saved()==checkpoint,
            "independent recovery did not converge");
  }
  cout << (modernA ? "Modern/Legacy" : "Legacy/Modern")
       << " shared checkpoint isolation passed" << endl;
}


void schedules(const string &path) {
  auto night = network(added, "Night");
  night["schedule"] = "7@22:00-06:00";
  night["slot_5g"] = slot(2, 3);
  fs::remove(path);
  Controller ac(config(network(first, "Day"), night), path, "");
  auto &a = ac.aps[id];
  a.info = {{"identity", id}};
  a.adopted = true;
  a.driver = "modern";
  auto &s = connectAP(ac, id);
  s.started = true;
  Inventory ap{{foreign, "External"}};
  constexpr time_t monday = 1704672000; // 2024-01-08 UTC
  auto at = [&](int minutes) { return Window::current(monday + minutes * 60); };
  a.minute = at(-121);
  ac.apply(id, {}, ac.cfg.merge(a.profiles, id, a.minute), true);
  expect(s, {"+" + first, "118"});
  ac.updateWindow(id, a, at(-120), 10);
  require(a.scheduleRetry && a.minute == at(-121), "busy boundary lost");
  finish(ac, ap);
  ac.updateWindow(id, a, at(0), 11);
  expect(s, {"+" + added, "+" + slot(2, 3), "118"});
  finish(ac, ap);
  ac.updateWindow(id, a, at(359), 12);
  require(s.q.empty(), "overnight reconfiguration");
  long monotonic = 13;
  for (int minute : {360, 359, 0, -1, -121, -120, 1440}) {
    bool open = minute >= -120 && minute < 360;
    bool changed = bool(ap.count(added)) != open;
    ac.updateWindow(id, a, at(minute), monotonic++);
    require(changed == !s.q.empty(), "redundant or missing clock transition");
    Rules rules;
    ac.cfg.merge(a.profiles, id, a.minute, &rules);
    for (auto &key : {added, slot(2, 3)})
      require(rules.at(key)->declines(id, at(minute)) == !open, "admission mismatch");
    if (!s.q.empty()) {
      string op = open ? "+" : "-";
      expect(s, {op + added, op + slot(2, 3), "118"});
      finish(ac, ap);
    }
    require(ap.count(added) == open && ap.count(slot(2, 3)) == open &&
            ap.at(first) == "Day" && ap.at(foreign) == "External", "clock jump");
  }
  // An opening missed while the AP is busy must not run after closing.
  ac.apply(id, {}, ac.cfg.merge(a.profiles, id, a.minute), true);
  expect(s, {"+" + first, "118"});
  ac.updateWindow(id, a, at(-1), monotonic++);
  require(a.scheduleRetry != 0, "missing deferral");
  finish(ac, ap);
  ac.updateWindow(id, a, at(360), monotonic++);
  require(!a.scheduleRetry && s.q.empty() && !ap.count(added), "stale opening");
  cout << "Overnight schedule and clock jumps passed" << endl;
}
// Alternate two real controller bindings so the entire retained window
// contains moves, the largest ordinary rows. Keep watches independent.
void journalHistory(const string &path) {
  using Log = EventJournal;
  auto cfg = config(network(first,"Office A"),network(stale,"Office B"));
  Controller ac(cfg,path,"");
  const string other = "02:00:00:00:00:02", client = "02:00:00:00:00:03";
  for (auto &who : {id,other}) {
    auto &a = ac.aps[who];
    a.info = {{"identity",who}};
    a.adopted = true;
    a.driver = who == id ? "legacy" : "modern";
    auto &s = connectAP(ac,who);
    s.remote.ss_family = AF_INET;
    s.started = s.configured = true;
    s.last = nowSec();
  }
  J request = {{"method","events"}};
  require(ac.call(request).at("events").empty(), "nonempty new journal");
  ac.station(id,{Evidence::Join,client,1,1});
  ac.station(id,{Evidence::Join,client,1,1});
  require(ac.sequence == 2 && ac.journal.retained() == 1, "refresh logged as join");
  for (size_t i = 0; i < Log::capacity; ++i)
    ac.station(i%2 ? id : other,{Evidence::Join,client,1,i%2 ? 1 : 2});
  string wire = ac.eventLine(request);
  J page = J::parse(wire);
  require(page == ac.call(request) && page.at("events").size() == 64 &&
          page.at("evicted") == 1 && page.at("oldest") == 2 && page.at("newest") == 1025 &&
          wire.size() <= Log::maxPageBytes && wire.find("Office") == string::npos &&
          wire.find("example-only") == string::npos, "move page size, contents or order");
  for (size_t i = 0; i < Log::pageLimit; ++i) {
    auto &row = page.at("events").at(i);
    require(row.at("code") == "client.move" && row.at("sequence") == 1025-i &&
            row.at("client") == client && row.at("ap") == (i%2 ? other : id) &&
            row.at("previous_ap") == (i%2 ? id : other) &&
            row.at("slot") == (i%2 ? stale : first) &&
            row.at("previous_slot") == (i%2 ? first : stale), "move lost prior binding");
  }
  auto status = J::parse(ac.statusLine(ControlPeers::limit));
  auto &recent = status.at("events");
  require(recent.size() == 40 && recent == ac.status().at("events") &&
          recent.dump().size() <= 8192 && ac.sequence == 1026, "recent history diverged");
  // A stale owner cannot end a new binding. Expiry is a distinct reason,
  // and neither the grace interval nor a late departure should log it again.
  ac.station(other,{Evidence::Leave,client,1,2});
  auto &c = ac.clients.at(client);
  c.heard = nowSec()-121;
  ac.tick();
  ac.station(id,{Evidence::Leave,client,1,1});
  c.left = nowSec()-ac.cfg.grace-1;
  ac.tick();
  auto expired = ac.call(request);
  require(expired.at("newest") == 1026 && ac.sequence == 1027 &&
          expired.at("events").front().at("code") == "client.expired" &&
          expired.at("events").front().at("reason") == "expired" &&
          !fs::exists(path), "missing or duplicate expiry");
  cout << "Event journal passed: record " << sizeof(Log::Record) << ", ring "
       << sizeof(Log::Ring) << ", bookkeeping " << sizeof(Log) << ", move page "
       << wire.size() << " (string capacity " << wire.capacity() << "), recent "
       << recent.dump().size() << " bytes" << endl;
}
#include "roaming.hpp"
#include "ethernet.hpp"
#include "grouping.hpp"
#include "batch.hpp"
#include "activity.hpp"
} // namespace

int main(int argc, char **argv) {
  try {
    if (argc == 2 && string(argv[1]) == "--rehearse-ports") {
      cout << ethernet::rehearsal::readFixture(cin).dump() << endl;
      return 0;
    }
    if (argc == 2 && string(argv[1]) == "--ports") {
      ethernetPreflight();
      return 0;
    }
    require(argc == 2 || (argc == 3 && (string(argv[2]) == "churn" || string(argv[2]) == "roaming" ||
                                       string(argv[2]) == "groups" || string(argv[2]) == "batch" ||
                                       string(argv[2]) == "activity")),
            "temporary directory required");
    string path = string(argv[1]) + "/fixture.json";
    require(!fs::exists(path) && !fs::exists(path + ".new"), "use a fresh test directory");
    if (argc == 3 && string(argv[2]) == "activity") {
      activityFixture(path);
      return 0;
    }
    if (argc == 3 && string(argv[2]) == "batch") {
      batchReviewFixture(path);
      return 0;
    }
    if (argc == 3 && string(argv[2]) == "groups") {
      apGrouping(path);
      return 0;
    }
    if (argc == 3 && string(argv[2]) == "roaming") {
      roamingTimeline(path);
      return 0;
    }
    if (argc == 3) {
      journalHistory(path);
      neighborBounds();
      triggerSources(path);
      for (auto driver : {"legacy","modern","probe"}) dispatchTypes(path,driver);
      dispatchTypes(path,"legacy",true);
      for (bool modern : {false,true})
        for (unsigned code : {0u,3u}) retiredReply(path,modern,code);
      for (bool modern : {false,true}) fragmentedReport(path,modern);
      churn::run(path);
      sharedCheckpoint(path,false);
      sharedCheckpoint(path,true);
      sharedReload(path,false);
      sharedReload(path,true);
      return 0;
    }
    reusedSlot(path,false);
    reusedSlot(path,true);
    absentDeletes(path,false);
    absentDeletes(path,true);
    preflightScale();
    fleet(path);
    restartFleet(path);
    midnight(path,false);
    midnight(path,true);
    matrix(path, false);
    matrix(path, true);
    schedules(path);
  } catch (const exception &e) {
    cerr << "Recovery test failed: " << e.what() << endl;
    return 1;
  }
}

// SPDX-License-Identifier: GPL-3.0-only
// E48. The review is pure. Only a subsequent ordinary reload creates work.
void batchReviewFixture(const string &path) {
  const string peer = "02:00:00:00:00:02", offline = "02:00:00:00:00:03",
               probe = "02:00:00:00:00:04", pending = "02:00:00:00:00:05";
  const string loopback = hexbin("7f000001");
  auto privateWlan = network(first, "Office");
  privateWlan["profile"] = "office";
  J base = J::array({J{{"type","controller"},{"interface","lo"}},network(first,"Lab"),privateWlan,
                     J{{"type","radio"},{"radio",1},{"channel",1}},
                     J{{"type","radio"},{"radio",1},{"ap",id},{"channel",6}}});
  Controller ac(Config(base),path,loopback);
  auto group = ac.apGroups.create("Floor");
  for (const auto &key : {id,peer,offline,probe,pending}) {
    auto &a = ac.aps[key];
    a.info = {{"identity",key}};
    if (key == pending) continue;
    a.adopted = true;
    a.driver = key == probe ? "probe" : "modern";
    if (key == offline || key == probe) continue;
    a.managed.slots = {first};
    a.epoch = ++ac.generation;
    auto &s = connectAP(ac,key);
    s.remote.ss_family = AF_INET;
    s.started = s.configured = true;
    s.provisionResult = "confirmed";
  }
  auto &one = ac.aps.at(id);
  auto &two = ac.aps.at(peer);
  one.profiles.push_back("office");
  one.managed.slots.insert(stale);
  ac.apGroups.members[id] = group;
  ac.save();
  const J saved = J::parse(ifstream(path));
  auto rows = base;
  for (size_t n : {1,2}) {
    rows[n].erase("key");
    rows[n]["credential_changed"] = false;
  }
  J draft = {{"selection",{{"group",group}}},{"rows",rows}};
  auto request = [&](const J &input) {
    return ac.call({{"method","batch_review"},{"draft",input}});
  };
  auto review = [&](const J &input) {
    auto r = request(input);
    require(!r.contains("error") && r.at("delivery") == "none" &&
            r.dump().find("example-only") == string::npos &&
            r.dump().find("\"key\"") == string::npos,"unsafe batch review");
    return r;
  };
  auto detail = [&](const J &r, const string &ap, bool selected) -> J {
    for (const auto &target : r.at("targets"))
      if (target.at("identity") == ap) {
        require(target.at("selected") == selected,"selection changed");
        return r.at("plans").at(target.at("plan").get<size_t>());
      }
    throw runtime_error("missing affected AP");
  };
  auto item = [&](const J &plan, const string &kind, const string &key = "") -> J {
    for (const auto &row : plan.at("items"))
      if (row.at("kind") == kind && (key.empty() || val(row,"slot",val(row,"radio")) == key)) return row;
    throw runtime_error("missing batch row");
  };
  auto none = review(draft);
  require(none.at("targets").size() == 1 && none.at("inventory") == 4 &&
          detail(none,id,true).at("state") == "unchanged","selection no-op");
  auto change = draft;
  change["rows"][1]["vlan"] = 101;
  change["rows"][3]["channel"] = 11;
  auto r = review(change);
  auto firstPlan = detail(r,id,true), secondPlan = detail(r,peer,false);
  require(r.at("targets").size() == 4 && r.at("blocked") == false &&
          firstPlan.at("state") == "ready" && secondPlan.at("state") == "ready" &&
          item(firstPlan,"wlan",first).at("current").at("vlan") == 0 &&
          item(firstPlan,"wlan",first).at("after").at("vlan") == 101 &&
          item(firstPlan,"wlan",stale).at("after").at("profile") == "office" &&
          item(firstPlan,"radio","1").at("state") == "unchanged" &&
          item(secondPlan,"radio","1").at("after").at("channel") == "11" &&
          detail(r,offline,false).at("reason") == "offline" &&
          detail(r,probe,false).at("reason") == "probe","shared scope and overrides");
  auto uci = change;
  uci.erase("rows");
  unsigned index = 0;
  for (auto row : change.at("rows")) {
    row[".type"] = row.at("type");
    row.erase("type");
    uci["values"][to_string(index++)] = row;
  }
  require(review(uci) == r,"standalone versus UCI batch");
  auto explicitAP = change;
  explicitAP["selection"] = {{"aps",J::array({id})}};
  require(review(explicitAP) == r,"explicit selection");
  ac.apGroups.members[peer] = group;
  require(detail(review(change),peer,true) == secondPlan,"membership not refreshed");
  ac.apGroups.members.erase(peer);
  for (auto invalid : {J{{"aps",J::array()}},J{{"aps",J::array({id,id})}},
                       J{{"aps",J::array({pending})}},J{{"group","missing"}}}) {
    auto bad = draft;
    bad["selection"] = invalid;
    require(request(bad).contains("error"),"invalid selection accepted");
  }
  auto key = draft;
  key["rows"][2]["credential_changed"] = true;
  auto rotated = review(key);
  require(rotated.at("targets").size() == 1 &&
          rotated.at("unaffected").size() == 3 &&
          item(detail(rotated,id,true),"wlan",stale).at("credential_changed") == true,
          "credential-only profile change missed");
  auto off = draft;
  off["selection"] = {{"aps",J::array({peer})}};
  off["rows"][2]["schedule"] = "1@09:00-10:00";
  off["rows"][2]["credential_changed"] = true;
  // Both sides are closed at this fixed Tuesday observation.
  const time_t tuesday = 1704153600;
  one.minute = Window::current(tuesday);
  ac.cfg.rules.emplace(make_pair("office",first),Rule(off["rows"][2]));
  auto dormant = ac.batchReview(off,tuesday);
  auto deferred = item(detail(dormant,id,false),"wlan",stale);
  require(deferred.at("state") == "skipped" && deferred.at("reason") == "inactive" &&
          deferred.at("credential_changed") == true && !deferred.contains("set"),
          "hidden future WLAN scope");
  ac.cfg.rules.clear();
  key["rows"][2]["key"] = "private-test-marker";
  require(request(key).contains("error") && request(key).dump().find("private-test-marker") == string::npos,
          "raw key accepted");
  auto guarded = change;
  guarded["rows"].push_back({{"type","radio"},{"ap",peer},{"radio",2},{"width","160"},{"channel",36}});
  require(detail(review(guarded),peer,false).at("state") == "blocked","missing width evidence");
  two.driver = "legacy";
  guarded = change;
  guarded["rows"][1]["auth"] = "sae-mixed";
  require(detail(review(guarded),peer,false).at("reason") == "driver","legacy accepted mixed security");
  two.driver = "modern";
  const auto oldInfo = two.info;
  two.info.update({{"model","TL-XAP1807GC-PoEDC"},{"hardware","1.0"},
                   {"firmware","1.0.7 Build 20211202 Rel.60892"}});
  require(detail(review(change),peer,false).at("reason") == "template","missing handler ignored");
  two.info["firmware"] = "Other build";
  require(review(change).at("blocked") == false,"template evidence transferred across builds");
  two.info = oldInfo;
  two.session->last -= 122;
  require(detail(review(change),peer,false).at("reason") == "stale","stale recipient");
  two.session->last = nowSec();
  require(!one.lastReload && !two.lastReload && one.session->q.empty() && two.session->q.empty() &&
          ac.reloadRevision == 0 && ac.sequence == 0 && saved == J::parse(ifstream(path)),
          "review changed controller or sent work");

  // No jack map follows from Join. Only a fixture adds a hypothetical
  // observation, and even then a proposed edit cannot reach Save & Apply.
  two.info.update({{"model","TL-XAP3000GI-PoE"},{"hardware","1.0"},
                   {"firmware","1.0.13 Build 20211209 Rel.59759"}});
  two.session->joinPorts.emplace().add(byte1(1));
  auto port = draft;
  port["rows"].push_back({{"type","ethernet_port"},{"ap",peer},{"jack",1},{"mode","access"},{"vlan",101}});
  auto portRow = item(detail(review(port),peer,false),"port");
  require(portRow.at("state") == "blocked" && portRow.at("current").is_null(),"invented port binding");
  using namespace ethernet;
  two.session->portBaseline = make_unique<Baseline>(Baseline{
    {peer,ac.instance,two.epoch,portProfile(two.info)},nowSec(),48,{{1,1,true,true,false}},
    {{Mode::Access,10}},true});
  portRow = item(detail(review(port),peer,false),"port");
  require(portRow.at("current").at("vlan") == 10 && portRow.at("after").at("vlan") == 101 &&
          portRow.at("reason") == "preview_only" && two.session->q.empty(),"port apply path");
  two.session->portBaseline.reset();

  auto next = base;
  next[1]["vlan"] = 101;
  next[3]["channel"] = 11;
  ac.reload(Config(next));
  require(ac.reloadRevision == 1 && review(change).at("revision") == 1,"missing new baseline");
  auto result = [&](const string &key) -> J {
    auto s = ac.status();
    for (const auto &a : s.at("devices"))
      if (a.at("identity") == key) return a.at("reload_work");
    throw runtime_error("missing reload outcome");
  };
  require(result(offline).at("reason") == "offline" && result(probe).at("reason") == "probe" &&
          result(id).at("steps").at(0).at("state") == "queued","reload skipped or queued");
  require(detail(review(draft),peer,false).at("reason") == "busy","pending queue ignored");
  Inventory left{{first,"Lab"},{stale,"Office"}}, right{{first,"Lab"}};
  expect(*one.session,{"-"+first,"+"+first,"118"});
  expect(*two.session,{"-"+first,"+"+first,"118"});
  // The memory peer has no UDP descriptor. A local send error is not sent.
  require(result(peer).at("steps").at(0).at("state") == "unknown","send failure claimed delivery");
  acknowledge(ac,left);
  acknowledge(ac,right,0,peer);
  ac.reload(Config(next));
  require(result(id).at("previous") == true && result(peer).at("previous") == true,
          "identical reload hid a pending queue");
  acknowledge(ac,left,3);
  finish(ac,right,peer);
  auto partial = result(id).at("steps");
  require(partial[0].at("state") == "acknowledged" && partial[1].at("state") == "failed" &&
          partial[2].at("state") == "skipped" && result(peer).at("steps")[2].at("state") == "acknowledged" &&
          !result(peer).contains("channels"),"lost partial failure or invented verification");
  require(item(detail(review(change),id,true),"recovery").at("state") == "ready","retry not shown");
  // Only a fresh post-queue channel report can verify that one field.
  auto &s = *two.session;
  s.joinReport = {{"source","join"},{"model_id",1943370824},{"hardware","1.0"},
                  {"radios",J::array({J{{"band_ghz","2.4"},{"max_ssids",4},{"max_stations",128}}})}};
  s.statistics = {{"wlans",J::array()},{"radios",J::array({J{{"radio",1},{"channel",11}}})}};
  s.statisticsAt = nowSec();
  auto band = change;
  band["rows"].push_back({{"type","radio"},{"radio",2},{"ap",peer},{"channel",44}});
  require(detail(review(band),peer,false).at("reason") == "capability",
          "missing Join band ignored");
  require(result(peer).at("channels")[0].at("match") == true,"missing independent channel match");
  s.statistics["radios"][0]["channel"] = 6;
  require(result(peer).at("channels")[0].at("match") == false,"missed channel conflict");
  ++two.epoch;
  connectAP(ac,peer).remote.ss_family = AF_INET;
  require(!result(peer).contains("channels") && result(peer).at("current") == false &&
          result(id).at("steps") == partial,"rejoin reused evidence or erased another failure");
  // A positive reply can be followed by a failed local deletion checkpoint.
  ac.reload(Config(J::array({base[0]})));
  one.session->tick();
  auto &queue = one.session->q;
  require(!queue.empty() && step(queue.front()) == "-"+first,"missing checkpoint removal");
  const auto reply = replyFor(queue.front(),0);
  require(fs::create_directory(path+".new"),"checkpoint setup");
  bool failed = false;
  try { ac.control(id,reply); }
  catch (const runtime_error &) { failed = true; }
  fs::remove(path+".new");
  const auto unsaved = result(id);
  require(failed && unsaved.at("reason") == "checkpoint" &&
          unsaved.at("steps")[0].at("state") == "failed" &&
          unsaved.at("steps")[1].at("state") == "skipped", "unsaved deletion reported as success");

  // Across a full inventory, only the AP losing its explicit channel
  // needs a distinct plan. Repeated reads create no controller-side review.
  Controller fleet(Config(base),path+".fleet",loopback);
  for (unsigned i = 0; i < 512; ++i) {
    const auto key = "02:00:00:00:"+hex2(i>>8)+":"+hex2(i&255);
    auto &ap = fleet.aps[key];
    ap.adopted = true;
    ap.driver = "modern";
    ap.info = {{"identity",key}};
  }
  rows.erase(4);
  const J all = {{"selection",{{"all",true}}},{"rows",rows}};
  for (int i = 0; i < 2; ++i) {
    const auto page = fleet.batchReview(all,time(nullptr));
    require(page.at("targets").size() == 512 && page.at("plans").size() == 2 &&
            item(detail(page,id,true),"radio","1").at("state") == "skipped" &&
            item(detail(page,peer,true),"radio","1").at("state") == "unchanged" &&
            page.dump().size() < 98304 && !fs::exists(path+".fleet"),"batch fleet scope or size");
  }
  cout << "Batch review, shared scope and mixed reload results passed" << endl;
}

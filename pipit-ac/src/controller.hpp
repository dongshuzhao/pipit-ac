// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "activity.hpp"
#include "ap-groups.hpp"
#include "capabilities.hpp"
#include "ethernet.hpp"
#include "events.hpp"
#include "history.hpp"
#include "journal.hpp"
#include "roaming.hpp"
#include <functional>
struct ManagedConfig {
  set<string> slots;
  bool wireless = false;

  bool operator!=(const ManagedConfig &other) const {
    return slots != other.slots || wireless != other.wireless;
  }
};

// Only durable choices are staged. Sessions and client ownership stay live
// until the entire choice (including any new slot records) has been saved.
struct APSettings {
  ManagedConfig managed;
  vector<string> profiles = {"default"};
  bool adopted = false;
  string driver = "probe";
  string country, desired, name;
};

bool validLocalName(const string &s) {
  return count_if(s.begin(), s.end(), [](unsigned char c) { return (c & 192) != 128; }) <= 50 &&
         none_of(s.begin(), s.end(), [](unsigned char c) { return c < 32; });
}

// Derive a local label from the same model shown in status. Keep it out of
// the saved alias, AP identity and driver checks. A later discovery can add
// model information, and clearing a rename restores the current default.
string defaultAPName(string label, const string &id) {
  if (id.size() != 17) return {};
  auto suffix = id.substr(12, 2) + id.substr(15, 2);
  for (auto &c : suffix) c = toupper(static_cast<unsigned char>(c));
  if (label.empty()) return "AP-" + suffix;
  label += "-" + suffix;
  return validLocalName(label) ? label : "AP-" + suffix;
}

// Discovery is a short-lived routing hint, never a durable identity.
struct DiscoveryAddress {
  sockaddr_storage address{};
  long seen = 0;
  bool panel = false;
  bool fresh(long now) const {
    return address.ss_family != AF_UNSPEC && now - seen <= 120;
  }
};

struct AP : APSettings {
  DiscoveryAddress hints[2];
  unsigned latest = 0;
  void rememberAddress(const sockaddr_storage &remote, long now, bool panel) {
    latest = remote.ss_family == AF_INET6;
    hints[latest] = {remote, now, panel};
    last = now;
  }
  void clearAddresses() { hints[0] = hints[1] = {}; }
  bool discovered(const sockaddr_storage &remote, long now) const {
    const auto &hint = hints[remote.ss_family == AF_INET6];
    return hint.fresh(now) && sameHost(hint.address, remote);
  }
  bool claims(const sockaddr_storage &remote, long now) const {
    return (session && sameHost(session->remote, remote)) || discovered(remote, now);
  }
  J info, discoveryReport;
  ReportedModel discoveryModel;
  uint32_t discoveryBoard = 0;
  PortReport discoveryPorts;
  int minute = Window::current(time(nullptr));
  long scheduleRetry = 0;
  unsigned invalidReports = 0;
  uint64_t epoch = 0;
  string led;
  long last = nowSec();
  unique_ptr<Session> session;
  APActivity activity;
  shared_ptr<ReloadProgress> lastReload;
  J lastFailure;
  unsigned attempts = 0, failures = 0, timeouts = 0;

  void closeSession(const char *reason, time_t wall = time(nullptr), long now = nowSec()) {
    if (session && !session->handshake.complete) {
      auto &h = session->handshake;
      h.finish(reason);
      lastFailure = h.status();
      lastFailure["attempt"] = attempts;
      ++failures;
      if (string(h.failure) == "timeout") ++timeouts;
    }
    if (session && (session->handshake.complete || online())) clearAddresses();
    if (adopted && session && session->started)
      activity.observe(wall, now, APActivity::Offline);
    session.reset();
  }
  bool online() const { return session && session->ready(); }
  bool currentSession(long sampled) const {
    return online() && session->last && sampled >= session->last && sampled - session->last <= 120;
  }
  APActivity::State management(long now, bool passive) const {
    if (passive) return APActivity::Unknown;
    return currentSession(now) && session->started ? APActivity::Connected : APActivity::Offline;
  }
  // Resolve the display label in the status copy only. No database name
  // enters the saved discovery record, driver checks or firmware matching.
  void describeModel(J &d, long now, bool passive) const {
    const bool live = !passive && adopted && currentSession(now);
    const bool fresh = hints[latest].fresh(now);
    const auto *join = live && !session->joinReport.is_null() ? &session->joinReport : nullptr;
    const auto *discovery = fresh && !discoveryReport.is_null() ? &discoveryReport : nullptr;
    const auto raw = val(info, "model");
    const auto hardware = val(info, "hardware");
    auto hint = val(info, "discovery_model_hint");
    bool conflict = hint == xap1800Hint && join && !matchesXap1800Report(*join);
    if (!raw.empty() || conflict || (hint != panelHint && hint != xap1800Hint) ||
        (hint == xap1800Hint && (hardware != "1.0" || val(info, "firmware") != xap1800Build || discovery))) {
      hint.clear();
      d.erase("discovery_model_hint");
    }
    const string fromJoin = join ? session->joinModel.name : "";
    const string fromDiscovery = discovery ? discoveryModel.name : "";
    const auto &reported = fromJoin.empty() ? fromDiscovery : fromJoin;
    if (!reported.empty()) {
      const auto label = ReportedModel::comparable(reported);
      for (const auto &name : {raw, hint, fromDiscovery})
        if (!name.empty() && ReportedModel::comparable(name) != label) conflict = true;
      for (auto report : {join, discovery})
        if (report && !hardware.empty() && val(*report, "hardware") != hardware) conflict = true;
      if (join && discovery && (join->at("model_id") != discovery->at("model_id") ||
          join->at("hardware") != discovery->at("hardware"))) conflict = true;
    }
    if (conflict) d["model_conflict"] = true;
    if ((join && session->joinModel.invalid) || (discovery && discoveryModel.invalid))
      d["invalid_model_name"] = true;
    const string label = !raw.empty() ? raw : conflict ? "" : !reported.empty() ? reported : hint;
    d["display_model"] = label;
    d["model_source"] = !raw.empty() ? "reported" : conflict ? "conflict" :
        !fromJoin.empty() ? "join_apdb" : !fromDiscovery.empty() ? "discovery_apdb" :
        !hint.empty() ? "inferred_discovery" : "unknown";
  }
  J portInventory(long sampled, bool passive) const {
    const bool fresh = hints[latest].fresh(sampled);
    const bool live = !passive && adopted && currentSession(sampled);
    const auto *join = live && session->joinPorts ? &session->joinReport : nullptr;
    const auto *discovery = fresh ? &discoveryReport : nullptr;
    bool mismatch = join && discovery && !join->is_null() && !discovery->is_null() &&
                    (join->at("model_id") != discovery->at("model_id") ||
                     join->at("hardware") != discovery->at("hardware"));
    J hint;
    if ((fresh || join) && !mismatch)
      hint = firmwarePorts(info, join, discovery, mismatch);
    return ethernetPorts(join ? session->joinPorts->value() : J(),
                         fresh ? discoveryPorts.value() : J(), hint, mismatch);
  }
  J portPreview(const string &id, const string &instance, long now, bool passive,
                const string &draft) const {
    const bool current = adopted && !passive && currentSession(now);
    const ethernet::Binding target{id, instance, current ? epoch : 0, portProfile(info)};
    return ethernet::preview(target, portInventory(now, passive),
                             current ? session->portBaseline.get() : nullptr, now, draft);
  }
  Nets associationNets(const Config &cfg, const string &id) const {
    if (!online() || !session->configured || driver == "probe")
      return {};
    return cfg.merge(profiles, id, minute);
  }
};
struct Client {
  string owner, ip, ip6, service;
  uint64_t generation = 0;
  int codec = 0, sampleRadio = 0;
  bool reassociated = false, mapped = false, radioPresence = false;
  int64_t joinedMs = 0;
  J rssi, metrics;
  long metricsAt = 0;
  long heard = 0, left = 0;
  time_t since = 0;
  bool weak = false;
  string previousAP, previousSlot;
  long movedAt = 0, seen5 = 0, signalAt = 0;
  unsigned moves = 0;
  bool confirmed() const { return heard && !left && generation && mapped; }
  long lastSeen() const { return radioPresence ? signalAt : heard; }
};
struct Controller {
  Config cfg;
  string state, ip;
  RateHistory history;
  map<string, AP> aps;
  APGroups apGroups;
  map<string, Client> clients;
  map<string, string> aliases;
  long lastReboot = -1;
  using Log = EventJournal;
  Log journal;
  // Local consumers receive only bindings that qualify for associations().
  function<void(J)> publish;
  uint64_t sequence = 0;
  void changed(J data) {
    ++sequence;
    if (publish) {
      data["sequence"] = sequence;
      data["instance"] = instance;
      publish(move(data));
    }
  }
  void retire(const string &addr, Client &c, Log::Kind why) {
    if (c.mapped && c.generation) {
      journal.add(why, c.owner, addr, c.service);
      changed({{"type","leave"}, {"reason",Log::leaveReason(why)}, {"mac",addr},
               {"ap",c.owner}, {"slot",c.service}, {"generation",c.generation}});
    }
    c.mapped = false;
    c.generation = 0;
  }
  J binding(const string &addr, const Client &c, const J &net) const {
    const auto now = nowSec();
    J row = {{"source","capwap"}, {"ap",c.owner}, {"session",aps.at(c.owner).epoch},
             {"generation",c.generation}, {"joined_ms",c.joinedMs}, {"mac",addr},
             {"slot",c.service}, {"ssid",net.at("ssid")}, {"vlan",net.at("vlan")},
             {"age",now - c.heard}};
    if (c.radioPresence) row["radio_presence_age"] = now - c.signalAt;
    return row;
  }
  uint64_t generation = 0;
  int requests = 0, responses = 0;
  string instance;
  J configReload;
  uint64_t reloadRevision = 0;
  Controller(Config config, string path, string address)
      : cfg(move(config)), state(path), ip(address),
        history(path + ".history", cfg.persistHistory) {
    unsigned char nonce[8];
    require(RAND_bytes(nonce, sizeof nonce) == 1, "No session identifier");
    for (auto b : nonce)
      instance += hex2(b);
    if (!fs::exists(state)) {
      history.samples.clear();
      return;
    }
    J data = J::parse(ifstream(state));
    apGroups.load(data);
    aliases = data.value("aliases", map<string, string>{});
    lastReboot = data.value("last_reboot", -1L);

    for (auto &[id, d] : data.at("devices").items()) {
      require(mac(rawmac(id)) == id);
      auto &a = aps[id];
      a.info = d.at("info");
      a.info.erase("source_ip"); // Older state files persisted the last peer IP.
      require(val(a.info, "identity") == id, "Inconsistent AP identity");
      auto known = d.value("managed_slots", set<string>{});
      for (int radio = 1; radio <= 2; ++radio)
        for (int wlan = 1; wlan <= 7; ++wlan) {
          auto key = slot(radio, wlan);
          if (known.count(key))
            a.managed.slots.insert(key);
        }
      a.managed.wireless = d.value("managed_wireless", false);
      a.driver = val(d, "driver", "probe");
      a.adopted = true;
      a.country = val(d, "country");
      a.desired = val(d, "led");
      a.name = val(d, "name");
      if (d.contains("ap_group")) {
        auto group = d.at("ap_group").get<string>();
        require(apGroups.names.count(group), "Unknown saved AP group");
        apGroups.members.emplace(id, group);
      }
      a.profiles = d.at("profiles").get<vector<string>>();
      a.profiles.erase(remove_if(a.profiles.begin(), a.profiles.end(),
                                 [&](auto &p) { return !cfg.groups.count(p); }),
                       a.profiles.end());
      validateDriver(a.driver, a.info, cfg.merge(a.profiles, id));
    }
    // Forget may have been interrupted between the two file replacements.
    auto &points = history.samples;
    auto count = points.size();
    points.erase(remove_if(points.begin(), points.end(), [&](const auto &p) {
      return !aps.count(p.id);
    }), points.end());
    history.dirty |= count != points.size();
  }
  void save() {
    J data = {{"devices", J::object()},
              {"version", 2},
              {"aliases", aliases},
              {"last_reboot", lastReboot}};
    if (apGroups.last)
      data["ap_groups"] = {{"last", apGroups.last}, {"names", apGroups.names}};
    for (auto &[id, a] : aps)
      if (a.adopted) {
        data["devices"][id] = {
            {"info", a.info},   {"driver", a.driver}, {"country", a.country},
            {"led", a.desired},  {"name", a.name},     {"profiles", a.profiles},
            {"managed_slots", a.managed.slots}, {"managed_wireless", a.managed.wireless}};
        if (apGroups.members.count(id))
          data["devices"][id]["ap_group"] = apGroups.members.at(id);
      }
    saveFile(state, data.dump(-1, ' ', false, J::error_handler_t::replace));
  }
  template<class T> void commit(T &current, T next) {
    static_assert(is_nothrow_swappable_v<T>);
    swap(current, next);
    try {
      save();
    } catch (...) {
      swap(current, next);
      throw;
    }
  }
  void commandFailure(const string &id, const Session &s) {
    auto kind = s.lastCode == -2 ? Log::Timeout : s.lastCode == -1 ? Log::BadResult : Log::Rejected;
    auto op = s.operation == "provision" ? Log::Provision : s.operation == "led" ? Log::Indicator :
              s.operation == "reboot" ? Log::Restart : s.operation == "reset" ? Log::Reset : Log::None;
    journal.add(kind, id, {}, op == Log::Provision ? val(s.provisionFailure,"slot") : "", op).value =
        s.lastCode;
  }
  const J &capabilities(const AP &a) const {
    if (a.online() && !a.session->joinReport.is_null())
      return a.session->joinReport;
    return a.discoveryReport;
  }

  // Discovery and catalog data cannot authorize a 160 MHz update.
  bool widthReady(const AP &a, const Config &config) const {
    if (val(config.settings(val(a.info, "identity"), 2), "bandwidth") != "5")
      return true;
    if (!a.online() || a.session->joinReport.is_null())
      return false;
    int matches = 0;
    for (const auto &radio : a.session->joinReport.at("radios"))
      if (radio.at("band_ghz") == "5") {
        if (!radio.value("mhz160", false))
          return false;
        ++matches;
      }
    return matches == 1;
  }

  J capabilityWarnings(const AP &a, const Nets &nets, bool legacy,
                       const Config *proposal = nullptr) const {
    const Config &settingsFor = proposal ? *proposal : cfg;
    J warnings = J::array();
    if (!legacy && !widthReady(a, settingsFor))
      warnings.push_back({{"code", "width_unverified"}, {"band_ghz","5"}});
    const auto &report = capabilities(a);
    if (report.is_null())
      return warnings;
    const auto &radios = report.at("radios");
    for (int radio = 1; radio <= (legacy ? 1 : 2); ++radio) {
      string band = radio == 1 ? "2.4" : "5";
      const J *match = nullptr;
      int matches = 0;
      for (const auto &candidate : radios)
        if (candidate.at("band_ghz") == band) {
          match = &candidate;
          ++matches;
        }
      // A report can contain several radios for a band. Slot numbering has
      // not been verified for those models.
      if (matches > 1)
        warnings.push_back({{"code", "ambiguous_band"}, {"band_ghz", band},
                            {"source", report.at("source")}});
      if (!matches && any_of(nets.begin(), nets.end(), [&](const auto &net) {
            return net.first[5] == '0' + radio;
          }))
        warnings.push_back({{"code","band_not_reported"}, {"band_ghz",band},
                            {"source",report.at("source")}});
      if (matches != 1)
        continue;
      J common = {{"band_ghz", band}, {"source", report.at("source")}};
      if (!legacy) {
        auto settings = settingsFor.settings(val(a.info, "identity"), radio);
        auto mode = val(settings, "mode");
        unsigned limit = number(val(settings, "radio_max_sta"), 1, 128);
        if (limit > match->at("max_stations").get<unsigned>())
          warnings.push_back({{"code","radio_limit"}, {"band_ghz",band},
                              {"requested",limit}, {"reported",match->at("max_stations")},
                              {"source",report.at("source")}});
        auto feature = mode == "8" ? "ac" : "ax";
        if ((mode == "8" || mode == "9" || mode == "10") &&
            match->contains(feature) && !match->at(feature).get<bool>()) {
          auto warning = common;
          warning["code"] = "mode_unavailable";
          warnings.push_back(move(warning));
        }
      }
      if (!legacy && match->value("be", false)) {
        auto warning = common;
        warning["code"] = "be_unverified";
        warnings.push_back(move(warning));
      }
      unsigned count = 0;
      for (const auto &[key, net] : nets) {
        if (key[5] != '0' + radio)
          continue;
        ++count;
        auto warning = common;
        warning["slot"] = key;
        unsigned limit = net.at("max_sta");
        if (!limit)
          limit = legacy ? 16 : 100;
        if (limit > match->at("max_stations").get<unsigned>()) {
          warning["code"] = "station_limit";
          warning["requested"] = limit;
          warning["reported"] = match->at("max_stations");
          warnings.push_back(warning);
        }
        if (net.at("security") == 4 && match->contains("wpa3") &&
            !match->at("wpa3").get<bool>()) {
          warnings.push_back({{"code", "wpa3_unavailable"}, {"slot", key},
                              {"band_ghz", band}, {"source", report.at("source")}});
        }
      }
      if (count > match->at("max_ssids").get<unsigned>()) {
        common["code"] = "ssid_limit";
        common["requested"] = count;
        common["reported"] = match->at("max_ssids");
        warnings.push_back(move(common));
      }
    }
    return warnings;
  }

  using Clock = chrono::steady_clock;
  map<string, Clock::time_point> blocks;

  void recheckAdmissions() {
    for (auto &[id, a] : aps)
      if (a.session)
        a.session->recheckAdmissions();
  }
  void expireBlocks() {
    auto now = Clock::now();
    auto size = blocks.size();
    for (auto it = blocks.begin(); it != blocks.end();)
      if (it->second <= now)
        it = blocks.erase(it);
      else
        ++it;
    if (blocks.size() != size)
      recheckAdmissions();
  }
  bool declined(const string &addr) const {
    return blocks.count(addr) || cfg.deny.count(addr) ||
           (!cfg.allow.empty() && !cfg.allow.count(addr));
  }
  // Only the socket path needs a serialized response. Keep its station
  // rows out of the object tree and finish the entire line before sending.
  string statusLine(size_t limit, time_t wall = time(nullptr)) {
    string line = "{\"devices\":[";
    auto metadata = status(&line, limit, wall);
    line += "],";
    journal.recent(metadata, &line);
    appendFields(line, metadata);
    line += "}\n";
    require(line.size() <= limit, "Response too large");
    return line;
  }
  string eventLine(const J &request) const {
    string line = "{";
    auto metadata = journal.page(request, instance, &line);
    appendFields(line, metadata);
    line += "}\n";
    require(line.size() <= Log::maxPageBytes, "Response too large");
    return line;
  }
  // Append fields to a JSON object that already has an array member.
  static void appendFields(string &line, const J &fields) {
    for (auto it = fields.begin(); it != fields.end(); ++it) {
      line += ',';
      line += J(it.key()).dump();
      line += ':';
      line += it->dump(-1, ' ', false, J::error_handler_t::replace);
    }
  }
  void checkWlans(RoamingPreflight &check, int device, const AP &a, long sampled,
                  const Nets &nets, bool layoutChanged, const J &off,
                  string &soleWlan) const {
    if (cfg.discoveryOnly || !a.adopted || !a.online()) return;
    if (a.driver == "probe") return check.block(device, "probe");
    const auto &s = *a.session;
    if (!a.currentSession(sampled))
      return check.block(device, "stale");
    if (configReload.is_object() && configReload.at("result") == "failed")
      return check.block(device, "reload_failed");
    if (s.provisionResult == "failed" || s.provisionResult == "timed_out" ||
        !s.provisionFailure.is_null())
      return check.block(device, "failed");
    if (s.provisionResult == "pending") return check.block(device, "pending");
    if ((a.driver != "legacy" && a.driver != "modern") ||
        !s.started || !s.configured || s.provisionResult != "confirmed")
      return check.block(device, "unconfirmed");
    // A poll can arrive after a window boundary but before updateWindow().
    if (a.scheduleRetry || layoutChanged)
      return check.block(device, "deferred");
    for (const auto &slot : off)
      check.block(device, "scheduled_off", slot.get_ref<const string &>());
    if (nets.empty() && off.empty()) return check.block(device, "no_wlans");
    for (const auto &[slot, net] : nets) {
      auto applied = s.confirmedWlans.find(slot);
      if (!a.managed.slots.count(slot) || applied == s.confirmedWlans.end() ||
          applied->second != net.at("ssid"))
        check.block(device, "unconfirmed", slot);
      else {
        check.add(device, slot, net);
        // Display hint only. A radio signal list contains no WLAN ID.
        if (nets.size() == 1 && a.managed.slots.size() == 1 &&
            s.confirmedWlans.size() == 1 && off.empty())
          soleWlan = slot;
      }
    }
  }
  J status(string *line = nullptr, size_t limit = 0, time_t wall = time(nullptr)) {
    const int current = Window::current(wall);
    expireBlocks();
    J temporary = J::array();
    auto now = Clock::now();
    for (auto &[addr, until] : blocks)
      temporary.push_back({{"mac", addr}, {"seconds", chrono::ceil<chrono::seconds>(until-now).count()}});
    map<string,J> rates;
    history.prune(time(nullptr));
    for (const auto &point : history.samples)
      rates[point.id].push_back({point.at, point.up, point.down});
    J devices = J::array(), sessions = J::array();
    // Index only references, in the existing MAC order. Avoid scanning all
    // clients for each AP and keep ages consistent across a large snapshot.
    map<string, vector<const decltype(clients)::value_type *>> byOwner;
    const auto sampled = nowSec();
    for (const auto &entry : clients)
      if (entry.second.heard) byOwner[entry.second.owner].push_back(&entry);
    vector<string> names;
    for (auto &[k, _] : cfg.groups)
      names.push_back(k);
    RoamingPreflight roaming;
    int device = 0;
    for (auto &[id, a] : aps) {
      J d = a.info;
      d["ethernet_ports"] = a.portInventory(sampled, cfg.discoveryOnly);
      d.erase("port_preview");
      if (a.session && a.session->portBaseline) {
        const auto baseline = a.portPreview(id, instance, sampled, cfg.discoveryOnly, "[]");
        if (baseline.at("state") == "preview") d["port_preview"] = baseline;
      }
      d.erase("roaming_join");
      if (a.online() && a.session->roamingJoin.present) {
        const auto &flags = a.session->roamingJoin;
        d["roaming_join"] = {{"ft18", flags.ft18}, {"control25", flags.control25},
                             {"extra53", flags.extra53}};
      }
      if (a.session)
        d["source_ip"] = endpointIP(a.session->remote);
      else if (a.hints[a.latest].fresh(nowSec()))
        d["source_ip"] = endpointIP(a.hints[a.latest].address);
      else if (a.adopted && !cfg.discoveryOnly)
        d["awaiting_discovery"] = true;
      if (a.adopted && rates.count(id))
        d["rate_history"] = move(rates.at(id));
      d["invalid_capabilities"] = a.invalidReports;
      const auto &report = capabilities(a);
      if (!report.is_null())
        d["capabilities"] = report;
      a.describeModel(d, sampled, cfg.discoveryOnly);
      d.update({{"status", a.adopted ? "adopted" : "pending"},
                {"ap_group", apGroups.group(id)},
                {"driver", a.driver},
                {"session", a.epoch},
                {"profiles", a.profiles},
                {"connected", a.online()},
                {"led", a.led},
                {"name", a.name.empty() ? defaultAPName(val(d, "display_model"), id) : a.name},
                {"name_automatic", a.name.empty()},
                {"default_led", a.desired},
                {"radios", J::array()},
                {"networks", J::array()},
                {"country", a.country},
                {"stations", J::array()},
                {"apply_slots", J::object()}});
      if (a.attempts) {
        J diag = {{"attempts", a.attempts}, {"failures", a.failures},
                  {"timeouts", a.timeouts}};
        if (a.session) diag["current"] = a.session->handshake.status();
        if (!a.lastFailure.is_null()) diag["last_failure"] = a.lastFailure;
        d["dtls"] = move(diag);
      }
      if (a.session) {
        if (!a.session->provisionFailure.is_null())
          d["provision_failure"] = a.session->provisionFailure;
        if (a.driver != "probe")
          d["declined_requests"] = a.session->declined;
        d["apply_status"] = a.session->result;
        if (a.driver != "probe")
          d["provision_status"] = a.session->provisionResult;
        if (a.online())
          d["transport"] = {
              {"version", SSL_get_version(a.session->ssl.get())},
              {"cipher", SSL_get_cipher_name(a.session->ssl.get())},
              {"cipher_id", SSL_CIPHER_get_protocol_id(
                                SSL_get_current_cipher(a.session->ssl.get()))}};
        long age = nowSec() - a.session->statisticsAt;
        if (a.online() && !a.session->statistics.is_null() && age >= 0 && age < 120) {
          d["statistics"] = a.session->statistics;
          d["statistics"]["age"] = age;
        }
        if (a.online())
          a.session->neighbors.appendTo(d, sampled);
        if (a.online() && !a.session->multiLinkRequests.empty()) {
          long now = nowSec();
          auto &requests = d["multi_link_requests"] = J::array();
          for (const auto &[at, request] : a.session->multiLinkRequests) {
            if (now - at >= 120)
              continue;
            requests.push_back(request);
            requests.back()["age"] = now - at;
          }
        }
        d["observed_radios"] = a.session->observedRadios;
        d["phase"] = a.session->phase;
        d["operation"] = a.session->operation;
        d["remaining"] = a.session->q.size();
        d["retries"] = a.session->retries;
        d["result_code"] = a.session->lastCode;
        d["duplicates"] = a.session->duplicates;
        d["rejected"] = a.session->rejected;
        d["configured"] = a.session->configured;
        d["vendor_elements"] = J::object();
        for (auto &[type, count] : a.session->elements)
          d["vendor_elements"][to_string(type)] = count;
        d["apply_slots"] = a.session->slots;
        sessions.push_back(
            {{"identity", id}, {"idle_seconds", sampled - a.session->last}});
      }
      Rules local;
      auto nets = cfg.merge(a.profiles, id, a.minute, &local);
      // Keep station interpretation on the queued layout. A recovery
      // started now must target the current window, even before tick().
      const bool deferred = cfg.scheduled && current != a.minute;
      Nets target;
      if (deferred) target = cfg.merge(a.profiles, id, current);
      const auto &desired = deferred ? target : nets;
      d["scheduled_off"] = J::array();
      for (auto &[key, rule] : local)
        if (!rule->window.open(current))
          d["scheduled_off"].push_back(key);
      d["schedule_deferred"] = a.scheduleRetry != 0;
      string soleWlan;
      checkWlans(roaming, device, a, sampled, nets, deferred && nets != desired,
                 d.at("scheduled_off"), soleWlan);
      ++device;
      if (a.session && !a.session->provisionFailure.is_null() && a.driver != "probe") {
        J restore = J::array(), remove = J::array();
        for (auto &[key, net] : desired)
          restore.push_back(key);
        for (auto &[key, unused] : recoverySlots(a, {}, desired, a.driver == "legacy"))
          remove.push_back(key);
        d["recovery"] = {{"set", restore}, {"delete", remove},
                         {"ready", a.online() && a.session->started && a.session->q.empty() &&
                                      (a.driver == "legacy" || widthReady(a, cfg))}};
      }
      int bands =
          a.driver == "legacy" || singleBand(val(a.info, "model")) ? 1 : 2;
      for (int r = 1; r <= bands; r++) {
        auto opts = cfg.settings(id, r);
        d["radios"].push_back(
            {{"radio", r},
             {"channel", opts.at("channel")},
             {"configured_power", a.driver == "modern" ? opts.at("power") : J(nullptr)},
             {"limit",
              a.driver == "legacy" ? J("16") : opts.at("radio_max_sta")}});
        // Compare only fresh, post-apply reports with a unique band and ID.
        // A match says nothing about the other wireless settings.
        if (a.driver != "modern" || !d.contains("statistics") ||
            !a.session->configured || a.session->joinReport.is_null())
          continue;
        const auto &caps = a.session->joinReport.at("radios");
        if (count_if(caps.begin(), caps.end(), [&](const J &cap) {
              return cap.at("band_ghz") == (r == 1 ? "2.4" : "5");
            }) != 1)
          continue;
        const auto &samples = d.at("statistics").at("radios");
        const J *match = nullptr;
        for (auto &sample : samples) {
          int ch = sample.at("channel");
          if (!Config::channelInBand(r, ch))
            continue;
          if (match) {
            match = nullptr;
            break;
          }
          match = &sample;
        }
        if (match && match->at("radio") == r) {
          int measured = match->at("channel");
          auto &row = d["radios"].back();
          row["reported_channel"] = measured;
          row["channel_match"] = to_string(measured) == opts.at("channel");
        }
      }
      d.erase("reload_work");
      if (a.adopted && a.lastReload) {
        const bool live = a.currentSession(sampled) && a.session->reload.lock() == a.lastReload;
        auto work = a.lastReload->report(live);
        // Only a fresh, unambiguous post-provision sample can check a
        // changed channel. No report verifies the whole wireless document.
        if (live)
          for (const auto &radio : d.at("radios")) {
            const int r = radio.at("radio");
            if (a.lastReload->channel[r-1] && radio.contains("channel_match"))
              work["channels"].push_back({{"radio", r}, {"match", radio.at("channel_match")}});
          }
        d["reload_work"] = move(work);
      }
      // Only managed slots are eligible for recovery. A fresh report can
      // corroborate activity but silence never establishes deletion.
      if (a.adopted && a.driver != "probe") {
        d["warnings"] = capabilityWarnings(a, desired, a.driver == "legacy");
        set<string> keys = a.managed.slots;
        for (const auto &entry : desired) keys.insert(entry.first);
        for (const auto &entry : d.at("apply_slots").items()) keys.insert(entry.key());
        d["reconciliation"] = J::array();
        for (const auto &key : keys) {
          J row = {{"slot",key}, {"desired",desired.count(key) != 0}};
          if (d.at("apply_slots").contains(key)) {
            const auto &step = d.at("apply_slots").at(key);
            row["action"] = step.at("op");
            row["result"] = step.at("state");
          }
          if (d.contains("statistics"))
            for (const auto &w : d.at("statistics").at("wlans"))
              if (w.at("radio") == key[5]-'0' && w.at("wlan") == key[11]-'0')
                row["reported_clients"] = w.at("clients");
          d["reconciliation"].push_back(move(row));
        }
      }
      for (auto &[key, net] : nets)
        d["networks"].push_back({{"slot", key},
                                 {"ssid", net.at("ssid")},
                                 {"vlan", net.at("vlan")},
                                 {"security", net.at("security")},
                                 {"auth", net.at("auth")},
                                 {"max_sta", net.at("max_sta")},
                                 {"isolate", net.at("isolate")}});
      if (line) {
        if (line->back() != '[') *line += ',';
        *line += "{\"stations\":[";
        d.erase("stations");
      }
      for (const auto *entry : byOwner[id]) {
        const auto &[mac, c] = *entry;
        const auto net = nets.find(c.service);
        J sta = J::object();
        sta["mac"] = mac;
        sta["ip"] = c.ip;
        sta["ipv6"] = c.ip6;
        sta["metrics"] = c.metrics;
        sta["metrics_age"] = c.metricsAt ? J(sampled - c.metricsAt) : J(nullptr);
        sta["evidence"] = c.left ? "left" : c.generation ? "join" : "sample";
        sta["element"] = c.codec;
        sta["reassociated"] = c.reassociated;
        sta["generation"] = c.generation;
        sta["mapped"] = c.mapped && !c.left;
        sta["age"] = sampled - c.heard;
        if (c.radioPresence && c.confirmed())
          sta["radio_presence_age"] = sampled - c.signalAt;
        sta["name"] = aliases.count(mac) ? aliases.at(mac) : "";
        sta["since"] = c.since;
        sta["weak"] = c.weak;
        sta["vlan"] = net != nets.end() ? net->second.at("vlan") : J(nullptr);
        sta["slot"] = c.service;
        sta["ssid"] = net != nets.end() ? val(net->second, "ssid") : "";
        if (c.sampleRadio) {
          sta["reported_radio"] = c.sampleRadio;
          if (!soleWlan.empty() && soleWlan[5] - '0' == c.sampleRadio)
            sta["slot_hint"] = soleWlan;
        }
        sta["signal_age"] = c.signalAt ? J(sampled - c.signalAt) : J(nullptr);
        sta["rssi"] = c.rssi;
        if (c.moves)
          sta["movement"] = {{"count",c.moves}, {"ap",c.previousAP},
                             {"slot",c.previousSlot}, {"age",sampled-c.movedAt}};
        // A comparison is advisory. Never steer, reject or expose credentials.
        if (c.mapped && c.seen5 && sampled-c.seen5 < 1800 &&
            c.signalAt && sampled-c.signalAt < 120 && c.rssi >= -65 &&
            c.rssi < 0 && c.service[5] == '1' && nets.count(c.service) &&
            a.driver == "modern" && a.online() && a.session->configured &&
            !declined(mac)) {
          for (const auto &[key, net] : nets)
            if (key[5] == '2' && net == nets.at(c.service) &&
                (!local.count(key) || !local.at(key)->declines(mac, a.minute))) {
              sta["alternative_slot"] = key;
              break;
            }
        }
        if (line) {
          if (line->back() != '[') *line += ',';
          *line += sta.dump(-1, ' ', false, J::error_handler_t::replace);
          require(line->size() <= limit, "Response too large");
        } else {
          d["stations"].push_back(move(sta));
        }
      }
      if (line) {
        *line += ']';
        appendFields(*line, d);
        *line += '}';
        require(line->size() <= limit, "Response too large");
      } else {
        devices.push_back(move(d));
      }
    }
    J result = {
            {"temporary_blocks", temporary},
            {"allowlist_active", !cfg.allow.empty()},
            {"ipv6", cfg.ipv6},
            {"history_persistent", cfg.persistHistory},
            {"history_error", history.error},
            {"discovery_only", cfg.discoveryOnly},
            {"config_reload", configReload},
            {"reload_revision", reloadRevision},
            {"instance", instance},
            {"sessions", sessions},
            {"ap_groups", apGroups.list()},
            {"profiles", names},
            {"journal", journal.summary()},
            {"countries", countries},
            {"counters",
             {{"discovery_requests", requests},
              {"discovery_responses", responses}}}};
    result["roaming_preflight"] = roaming.result();
    if (!line) {
      result["devices"] = move(devices);
      journal.recent(result);
    }
    return result;
  }
  Nets recoverySlots(const AP &a, Nets old, const Nets &desired,
                     bool legacy) const {
    for (const auto &key : a.managed.slots)
      if (!desired.count(key) &&
          (!legacy || (key[5] == '1' && key[11] <= '4')))
        old.try_emplace(key, nullptr);
    return old;
  }

  ManagedConfig plannedConfig(const AP &a, const Queue &q) const {
    auto known = a.managed;
    for (const auto &frame : q) {
      if (u(frame, 11) == 1)
        known.slots.insert(slot(u(frame, 20), u(frame, 21)));
      else if (u(frame, 11) == 7 && num(frame, 16) == 37 && num(frame, 26) == 118)
        known.wireless = true;
    }
    return known;
  }

  void queueProvision(const string &id, Queue q) {
    invalidate(id);
    aps.at(id).session->recheckAdmissions();
    aps.at(id).session->start(move(q));
  }

  // One resolution of profile removals, schedules and retry eligibility
  // for both a dry run and a real reload. No frame creation here.
  struct ReloadTarget {
    vector<string> names;
    Nets before, after;
    bool radioChange = false, retry = false;
    string skip;
  };
  ReloadTarget resolveReload(const string &id, const AP &a, const Config &next, int current,
                             SlotSources *oldSlots = nullptr, SlotSources *newSlots = nullptr) const {
    ReloadTarget t;
    for (const auto &p : a.profiles)
      if (next.groups.count(p)) t.names.push_back(p);
    // A busy session keeps its queued layout until a deferred transition.
    const int target = a.session && !a.session->q.empty() ? a.minute : current;
    t.before = cfg.merge(a.profiles, id, a.minute, nullptr, oldSlots);
    t.after = next.merge(t.names, id, target, nullptr, newSlots);
    t.radioChange = a.driver == "modern" &&
                    (cfg.settings(id, 1) != next.settings(id, 1) ||
                     cfg.settings(id, 2) != next.settings(id, 2));
    if (next.discoveryOnly) t.skip = "passive";
    else if (a.driver == "probe") t.skip = "probe";
    else if (!a.online() || !a.session->started) t.skip = "offline";
    else {
      const auto &result = a.session->provisionResult;
      t.retry = result == "failed" || result == "timed_out";
      if (t.before == t.after && !t.radioChange && !t.retry)
        t.skip = "unchanged";
    }
    return t;
  }

  J batchReview(const J &draft, time_t wall) const;

  void reload(Config next, time_t wall = time(nullptr), long sampled = nowSec()) {
    const int current = Window::current(wall);
    require(cfg.ipv6 == next.ipv6, "Restart to change IPv6 transport");
    require(cfg.dtlsVersion == next.dtlsVersion, "Restart to change DTLS version");
    require(cfg.device == next.device, "Restart to change device");
    map<string, Queue> work;
    map<string, shared_ptr<ReloadProgress>> progress;
    map<string, ManagedConfig> managed;
    map<string, vector<string>> names;
    for (auto &[id, a] : aps)
      if (a.adopted) {
        auto target = resolveReload(id, a, next, current);
        validateDriver(a.driver, a.info, next.merge(target.names, id));
        names[id] = move(target.names);
        if (!target.skip.empty()) {
          // A policy-only reload may overlap an outstanding queue. Keep
          // following its replies, explicitly attributed to earlier work.
          if (target.skip == "unchanged" && a.session->provisionResult == "pending" &&
              a.lastReload && a.session->reload.lock() == a.lastReload) {
            progress.emplace(id, a.lastReload);
            continue;
          }
          auto row = make_shared<ReloadProgress>(Queue{});
          row->reason = target.skip;
          progress.emplace(id, move(row));
          continue;
        }
        require(a.session->q.empty(), "AP busy, retry reload");
        bool legacy = a.driver == "legacy", full = !a.session->configured;
        require(legacy || widthReady(a, next), "160 MHz needs a matching join report");
        auto &q = work[id];
        q = provision(next, recoverySlots(a, move(target.before), target.after, legacy),
                      target.after, id, a.country, legacy, full, target.radioChange || a.managed.wireless);
        if (full && !a.desired.empty())
          q.push_back(ledMsg(a.desired));
        managed[id] = plannedConfig(a, q);
        auto row = make_shared<ReloadProgress>(q);
        if (q.empty()) row->reason = "unchanged";
        if (target.radioChange)
          for (int r : {1, 2})
            row->channel[r-1] = cfg.settings(id,r).at("channel") != next.settings(id,r).at("channel");
        progress.emplace(id, move(row));
      }
    // Commit the profile and slot records together before publishing the
    // new config or making any provisioning queues eligible to send.
    auto swapState = [&] {
      for (auto &[id, n] : names)
        aps.at(id).profiles.swap(n);
      for (auto &[id, nextManaged] : managed)
        swap(aps.at(id).managed, nextManaged);
    };
    bool changed = any_of(names.begin(), names.end(), [&](const auto &entry) {
      return aps.at(entry.first).profiles != entry.second;
    }) || any_of(managed.begin(), managed.end(), [&](const auto &entry) {
      return aps.at(entry.first).managed != entry.second;
    });
    if (changed) {
      swapState();
      try {
        save();
      } catch (...) {
        swapState();
        throw;
      }
    }
    if (cfg.deny != next.deny || cfg.allow != next.allow ||
        !cfg.rules.empty() || !next.rules.empty())
      recheckAdmissions();
    if (history.persistent != next.persistHistory) {
      history.persistent = next.persistHistory;
      history.dirty = true;
      history.error = !history.persistent && unlink(history.path.c_str()) && errno != ENOENT;
    }
    const bool trackingChanged = cfg.discoveryOnly != next.discoveryOnly;
    cfg = move(next);
    for (auto &[id, a] : aps) {
      if (a.session && a.session->panelReports == PanelReports::Request &&
          !cfg.legacyReportAPs.count(id))
        a.session->clearPanelReports();
      if (a.adopted && (!a.session || a.session->q.empty())) {
        a.minute = current;
        a.scheduleRetry = 0;
      }
    }
    if (cfg.discoveryOnly)
      for (auto &[id, a] : aps) {
        a.session.reset();
        a.clearAddresses();
        invalidate(id);
      }
    if (trackingChanged)
      for (auto &[id, a] : aps)
        if (a.adopted) a.activity.observe(wall, sampled, a.management(sampled, cfg.discoveryOnly));
    ++reloadRevision;
    for (auto &[id, row] : progress) {
      auto &last = aps.at(id).lastReload;
      if (last == row) last->previous = true;
      else last = move(row);
    }
    for (auto &[id, q] : work) {
      queueProvision(id, move(q));
      auto &a = aps.at(id);
      a.session->reload = a.lastReload;
    }
  }
  string ledMsg(string v) {
    return msg(7, 230, tlv(37, string(6, 0) + tlv(57, word(v == "on"))));
  }
  void apply(const string &id, const Nets &old, const Nets &nets, bool full,
             APSettings *edit = nullptr) {
    auto &a = aps.at(id);
    require(a.driver != "probe" && a.online() && a.session->started,
            "Managed session required");
    require(a.session->q.empty(), "AP busy");
    validateDriver(a.driver, a.info, nets);
    bool legacy = a.driver == "legacy";
    require(legacy || widthReady(a, cfg), "160 MHz needs a matching join report");
    const auto &result = a.session->provisionResult;
    full = full || result == "failed" || result == "timed_out";
    Queue q = provision(cfg, recoverySlots(a, old, nets, legacy), nets,
                        id, edit ? edit->country : a.country, legacy, full, a.managed.wireless);
    const auto &desired = edit ? edit->desired : a.desired;
    if (full && !desired.empty())
      q.push_back(ledMsg(desired));
    auto known = plannedConfig(a, q);
    if (edit) {
      edit->managed = move(known);
      commit<APSettings>(a, move(*edit));
    } else if (known != a.managed) {
      commit(a.managed, move(known));
    }
    queueProvision(id, move(q));
  }
  void reapply(const string &id, time_t wall, APSettings *edit = nullptr) {
    auto &a = aps.at(id);
    const int target = Window::current(wall);
    apply(id, {}, cfg.merge(a.profiles, id, target), true, edit);
    // Do not consume a deferred transition on a busy or failed apply.
    a.minute = target;
    a.scheduleRetry = 0;
  }
  J associations() {
    J active = J::array();
    for (auto &[id, a] : aps) {
      auto nets = a.associationNets(cfg, id);
      if (nets.empty()) continue;
      for (auto &[addr, c] : clients) {
        if (c.owner != id || !c.confirmed() || !nets.count(c.service))
          continue;
        active.push_back(binding(addr, c, nets.at(c.service)));
      }
    }
    return {{"instance", instance}, {"sequence",sequence}, {"associations", move(active)}};
  }
  // Element 88 uses the same eligibility as associations(). During parsing
  // clients is still the pre-event map. Resolve only referenced APs and keep
  // just their effective slot names for the lifetime of this event.
  struct TriggerLookup {
    const Controller &ac;
    const string &reporter;
    map<string, set<string>> slots;

    bool active(const string &id, const string &key) {
      auto [it, inserted] = slots.try_emplace(id);
      if (inserted) {
        auto peer = ac.aps.find(id);
        if (peer != ac.aps.end())
          for (const auto &net : peer->second.associationNets(ac.cfg, id))
            it->second.insert(net.first);
      }
      return it->second.count(key);
    }

    using Source = NeighborReports::Source;
    Source operator()(const string &addr, unsigned radio, unsigned wlan) {
      auto it = ac.clients.find(addr);
      if (it == ac.clients.end() || !it->second.confirmed())
        return Source::Unknown;
      const auto &client = it->second;
      const auto key = slot(radio, wlan);
      if (!active(reporter, key) || !active(client.owner, client.service))
        return Source::Unknown;
      return client.owner == reporter && client.service == key
                 ? Source::Match : Source::Elsewhere;
    }
  };
  J call(const J &r, time_t wall = time(nullptr), long sampled = nowSec()) {
    string op = val(r, "method");
    if (op == "events")
      return journal.page(r, instance);
    if (op == "activity") {
      require(r.size() == 2 && r.contains("identity") && r.at("identity").is_string(),
              "Expected one AP identity");
      const auto &id = r.at("identity").get_ref<const string &>();
      const auto it = aps.find(id);
      require(it != aps.end() && it->second.adopted, "Expected an adopted AP");
      const auto &a = it->second;
      auto result = a.activity.report(wall, sampled, a.management(sampled, cfg.discoveryOnly));
      result["instance"] = instance;
      result["identity"] = id;
      return result;
    }
    string id = val(r, "identity"), v = val(r, "value");
    if (op == "status")
      return status(nullptr, 0, wall);
    if (op == "batch_review") {
      try {
        return batchReview(r.at("draft"), wall);
      } catch (const exception &) {
        // Never echo a malformed configuration value or a JSON parser error.
        return {{"error", "Invalid batch review or limit exceeded"}};
      }
    }
    if (op == "port_preview") {
      require(aps.count(id), "Unknown AP");
      return aps.at(id).portPreview(id, instance, nowSec(), cfg.discoveryOnly, v);
    }
    if (op == "preview") {
      require(aps.count(id), "Unknown AP");
      auto &a = aps.at(id);
      string driver = v.empty() ? a.driver : v;
      validateDriver(driver, a.info, cfg.merge(a.profiles, id));
      auto nets = cfg.merge(a.profiles, id, Window::current(wall));
      J plan = J::array();
      if (driver != "probe") {
        bool legacy = driver == "legacy";
        for (auto &frame : provision(cfg, recoverySlots(a, {}, nets, legacy),
                                     nets, id, a.country, legacy, true, a.managed.wireless)) {
          if (u(frame, 11) == 1) {
            string key = slot(u(frame, 20), u(frame, 21));
            if (num(frame, 16) == 1027) {
              plan.push_back({{"command", "delete_wlan"}, {"slot", key}});
              continue;
            }
            auto &net = nets.at(key);
            plan.push_back({{"command", "wlan"},
                            {"slot", key},
                            {"ssid", net.at("ssid")},
                            {"security", net.at("security")},
                            {"vlan", net.at("vlan")},
                            {"element", driver == "legacy" ? 9 : 99}});
          } else if (num(frame, 16) == 37) {
            // Preview the same merged radio values as the type-118 writer.
            // Never return the template or the WLAN credentials.
            J radios = J::array();
            for (int r = 1; r <= 2; ++r)
              radios.push_back(cfg.previewRadio(id, r));
            plan.push_back({{"command", "wireless"}, {"element", 118},
                            {"radios", move(radios)}});
          } else
            plan.push_back({{"command", "radio"}, {"country", a.country}});
        }
        if (!a.desired.empty())
          plan.push_back({{"command", "led"}, {"value", a.desired}});
      }
      return {{"driver", driver},
              {"commands", plan},
              {"warnings", driver == "probe" ? J::array()
                                              : capabilityWarnings(a, nets, driver == "legacy")},
              {"discovery_only", cfg.discoveryOnly}};
    }
    if (op == "associations")
      return associations();
    // These administrator actions only change the local inventory. They
    // work in Discovery only and Probe without touching an AP session.
    if (op == "group_create" || op == "group_rename" || op == "group_delete" || op == "group_move") {
      require((!r.contains("identity") || r.at("identity").is_string()) &&
              r.contains("value") && r.at("value").is_string(), "Invalid AP group request");
      auto next = apGroups;
      string group = id;
      if (op == "group_create") {
        require(id.empty(), "Invalid AP group request");
        group = next.create(v);
      } else if (op == "group_move") {
        require(aps.count(id) && aps.at(id).adopted, "AP not adopted");
        require(v == "default" || next.names.count(v), "Unknown AP group");
        group = v;
        if (v == "default") next.members.erase(id);
        else next.members[id] = v;
      } else {
        require(next.names.count(id), "Unknown AP group");
        if (op == "group_rename") next.setName(id, v);
        else next.remove(id, v);
      }
      if (next.names != apGroups.names || next.members != apGroups.members)
        commit(apGroups, move(next));
      return {{"ok", true}, {"group", group}, {"delivery", "none"}};
    }
    require(!cfg.discoveryOnly || op == "forget", "Discovery only");
    if (op == "block_client") {
      id = deviceId(id);
      auto bytes = rawmac(id);
      require(bytes != string(6, 0) && !(u(bytes, 0) & 1), "Invalid client MAC");
      int seconds = number(v, 0, 86400);
      expireBlocks();
      if (seconds) {
        require(blocks.size() < 256 || blocks.count(id), "Temporary block limit reached");
        blocks[id] = Clock::now() + chrono::seconds(seconds);
        journal.add(Log::Block, {}, id);
      } else if (blocks.erase(id))
        journal.add(Log::Unblock, {}, id);
      recheckAdmissions();
      return {{"ok", true}};
    }
    if (op == "rename" || op == "client_name") {
      require(validLocalName(v), "Maximum 50 characters");
      if (op == "client_name") {
        require(clients.count(id) || aliases.count(id), "Unknown client");
        if ((aliases.count(id) ? aliases.at(id) : "") == v)
          return {{"ok", true}};
        auto next = aliases;
        if (v.empty())
          next.erase(id);
        else
          next[id] = v;
        commit(aliases, move(next));
        journal.add(Log::ClientName, {}, id);
        return {{"ok", true}};
      }
    }
    require(aps.count(id), "Unknown AP");
    auto &a = aps.at(id);
    if (op == "adopt" || op == "driver") {
      require(a.adopted == (op == "driver"), "Check adoption state");
      string driver = v.empty() ? "probe" : v;
      validateDriver(driver, a.info, cfg.merge(a.profiles, id));
      require(driver == "probe" || !a.session || a.session->q.empty(),
              "AP busy");
      APSettings next = a;
      next.driver = driver;
      next.adopted = true;
      commit<APSettings>(a, move(next));
      if (a.session) a.clearAddresses();
      a.session.reset();
      a.activity.observe(wall, sampled, cfg.discoveryOnly ? APActivity::Unknown : APActivity::Offline);
      invalidate(id);
    } else {
      require(a.adopted, "AP not adopted");
      if (a.driver == "probe")
        require(op == "forget" || op == "rename",
                "Probe mode blocks AP commands");
      if (op == "rename")
        commit(a.name, v);
      else if (op == "default_led" && (v.empty() || v == "on" || v == "off"))
        commit(a.desired, v);
      else if (op == "forget" && v == id) {
        commit<APSettings>(a, APSettings{});
        apGroups.members.erase(id);
        a.activity = {};
        a.lastReload.reset();
        invalidate(id);
        a.session.reset();
        a.clearAddresses();
        a.lastFailure = nullptr;
        a.attempts = a.failures = a.timeouts = 0;
        history.forget(id);
        a.led.clear();
        for (auto it = clients.begin(); it != clients.end();)
          if (it->second.owner == id)
            it = clients.erase(it);
          else
            ++it;
      } else if (op == "assign") {
        vector<string> names = {"default"};
        istringstream in(v);
        string n;
        while (getline(in, n, ','))
          if (!n.empty() && find(names.begin(), names.end(), n) == names.end())
            names.push_back(n);
        validateDriver(a.driver, a.info, cfg.merge(names, id));
        const bool busy = a.session && !a.session->q.empty();
        int target = busy ? a.minute : Window::current(wall);
        auto nets = cfg.merge(names, id, target);
        auto before = cfg.merge(a.profiles, id, a.minute);
        APSettings next = a;
        next.profiles = move(names);
        if (before != nets && a.online() && a.session->started)
          apply(id, before, nets, false, &next);
        else
          commit<APSettings>(a, move(next));
        if (!busy) {
          a.minute = target;
          a.scheduleRetry = 0;
        }
        if (a.session && !cfg.rules.empty())
          a.session->recheckAdmissions();
      } else if (op == "reapply") {
        reapply(id, wall);
      } else if (op == "country") {
        require(find(countries.begin(), countries.end(), v) != countries.end(),
                "Unsupported country");
        require(a.driver == "modern" && (!a.session || a.session->q.empty()),
                "Requires idle modern AP");
        APSettings next = a;
        next.country = v;
        if (a.online() && a.session->started)
          reapply(id, wall, &next);
        else
          commit<APSettings>(a, move(next));
      } else if (op == "led" && (v == "on" || v == "off")) {
        require(a.online(), "AP offline");
        a.session->start({ledMsg(v)}, "led");
      } else if ((op == "reboot" || op == "factory_reset") && v == id) {
        require(a.online() && a.session->q.empty(), "AP offline or busy");
        if (op == "reboot")
          a.session->start({msg(17, 0)}, "reboot");
        else
          a.session->start(
              {msg(17, 0, tlv(37, hexbin("0000000000000023000400000003")))},
              "reset");
        invalidate(id);
      } else
        throw runtime_error("Unknown action or missing confirmation");
    }
    journal.action(id, op);
    return {{"ok", true}};
  }
  // A binding belongs to one live AP session and configured endpoint.
  // Disconnects and changes invalidate it immediately, independently of
  // the display grace period.
  void invalidate(const string &id) {
    for (auto &[addr, c] : clients)
      if (c.owner == id && c.heard) {
        c.heard = 0;
        c.left = nowSec();
        retire(addr, c, Log::Invalidated);
      }
  }
  void updateSignal(const string &addr, Client &c, int radio, const J &rssi) {
    bool weak = cfg.monitor && radio >= 1 && radio <= 2 && rssi <= cfg.warn[radio - 1];
    if (weak && !c.weak)
      journal.add(Log::Weak, c.owner, addr, c.service).value = rssi.get<int>();
    c.weak = weak;
    c.rssi = rssi;
    c.signalAt = nowSec();
  }
  // A zero count ends only radio observations. Nonempty lists may be partial.
  void observeSignals(const string &id, const EventBatch::SignalList &list, bool clean) {
    if (list.rows.empty()) {
      for (auto it = clients.begin(); it != clients.end();) {
        auto &c = it->second;
        if (c.owner == id && c.sampleRadio == list.radio && c.heard) {
          journal.add(Log::SignalEnd, id, it->first);
          it = clients.erase(it);
        } else ++it;
      }
      return;
    }
    const auto &a = aps.at(id);
    const auto &s = *a.session;
    const long now = nowSec();
    // Without a request this session, require a single unambiguous WLAN.
    // A radio sample cannot choose a slot or create a client binding.
    const bool eligible = (s.panelReports == PanelReports::Request && cfg.legacyReportAPs.count(id)) ||
                          (s.panelReports == PanelReports::SingleWlan &&
                           s.confirmedWlans.size() == 1 && a.managed.slots.size() == 1);
    const bool track = clean && eligible && s.reportsAfter && a.currentSession(now) &&
                       s.phase == "run" && s.provisionResult == "confirmed" && !a.scheduleRetry &&
                       a.adopted && a.driver == "legacy" && !cfg.discoveryOnly && list.radio == 1 &&
                       !(configReload.is_object() && configReload.at("result") == "failed");
    for (const auto &[addr, signal] : list.rows) {
      // Keep slot timestamp, ownership and generation tied to the type 2 join.
      auto it = track && signal >= -95 && signal < 0 ? clients.find(addr) : clients.end();
      if (it != clients.end()) {
        auto &c = it->second;
        if (c.owner == id && c.confirmed() && c.codec == 2 &&
            c.generation > *s.reportsAfter && c.service.compare(0, 7, "radio1_") == 0 &&
            s.confirmedWlans.count(c.service) && a.managed.slots.count(c.service) &&
            now >= c.lastSeen() && now - c.lastSeen() < 120) {
          updateSignal(addr, c, list.radio, signal);
          c.radioPresence = true;
          continue;
        }
      }
      station(id, {Evidence::Sample, addr, list.radio, 0, signal, "", 51});
    }
  }
  void station(const string &id, const StationEvent &e) {
    if (e.kind == Evidence::MultiLink) {
      aps.at(id).session->observeRequest(e.multiLink);
      return;
    }
    const auto &addr = e.addr;
    auto it = clients.find(addr);
    if (e.kind == Evidence::Address) {
      if (it != clients.end() && it->second.owner == id && it->second.heard &&
          !it->second.left) {
        auto &c = it->second;
        (e.address.find(':') == string::npos ? c.ip : c.ip6) = e.address;
      }
      return;
    }
    const int sampleRadio = e.kind == Evidence::Sample && e.codec == 51 ? e.radio : 0;
    const auto service = sampleRadio ? string() : slot(e.radio, e.network);
    if (e.kind == Evidence::Leave) {
      if (it != clients.end() && it->second.owner == id &&
          it->second.service == service && !it->second.left) {
        it->second.left = nowSec();
        retire(addr, it->second, Log::Departure);
      }
      return;
    }
    if (clients.size() >= 4096 && it == clients.end()) {
      // Retained display rows must not lock out new join evidence.
      // Samples alone cannot evict a client or resurrect a departure.
      if (e.kind != Evidence::Join) return;
      auto rank = [](const Client &row) {
        return make_pair(!row.left, row.left ? row.left : row.heard);
      };
      auto victim = clients.end();
      for (auto i = clients.begin(); i != clients.end(); ++i) {
        const auto &old = i->second;
        if (!old.mapped && !old.generation &&
            (victim == clients.end() || rank(old) < rank(victim->second)))
          victim = i;
      }
      if (victim == clients.end()) return;
      clients.erase(victim);
    }
    auto &c = clients[addr];
    bool moved = c.owner != id || c.service != service || sampleRadio != c.sampleRadio;
    bool joining = e.kind == Evidence::Join;
    const bool stronger = c.sampleRadio && !sampleRadio && c.owner == id &&
                          c.sampleRadio == e.radio;
    if (!joining && ((c.heard && moved && !stronger) ||
                     (c.left && !c.sampleRadio && (c.heard || nowSec() - c.left < 120))))
      return;
    const bool wasActive = c.confirmed();
    const auto previous = c.generation;
    Nets nets;
    if (joining) {
      auto &ap = aps.at(id);
      if (ap.session->configured && ap.driver != "probe")
        nets = cfg.merge(ap.profiles, id, ap.minute);
      if (wasActive && !nets.count(service)) {
        // An observing or still-provisioning peer cannot take ownership
        // from a different AP with a confirmed mapping.
        if (c.owner != id) return;
        retire(addr, c, Log::Unmapped);
      }
    }
    const bool fresh = !c.heard || moved || c.left;
    if (joining && nets.count(service) && (!wasActive || moved)) {
      auto &record = journal.add(wasActive ? Log::Move : Log::Join, id, addr, service);
      if (wasActive) {
        record.previousAP = Log::Address(c.owner);
        record.previousSlot = Log::Slot(c.service);
      }
    } else if (joining && !nets.count(service) && (fresh || !c.generation)) {
      journal.add(Log::Report, id, addr, service);
    } else if (!joining && fresh) {
      journal.add(Log::Sample, id, addr, service);
    }
    if (fresh) {
      Client next;
      if (wasActive && moved && nets.count(service)) {
        next.previousAP = c.owner;
        next.previousSlot = c.service;
        next.movedAt = nowSec();
        next.moves = c.moves + 1;
        next.seen5 = c.seen5;
      }
      c = move(next);
      c.since = time(nullptr);
      c.owner = id;
      c.service = service;
      c.codec = e.codec;
      c.sampleRadio = sampleRadio;
    }
    if (joining) {
      c.generation = ++generation;
      c.joinedMs = chrono::duration_cast<chrono::milliseconds>(
                       chrono::steady_clock::now().time_since_epoch())
                       .count();
      c.mapped = nets.count(service);
      if (c.mapped && e.radio == 2)
        c.seen5 = nowSec();
      c.codec = e.codec;
      c.reassociated = e.reassociated;
    }
    if (!e.metrics.is_null()) {
      c.metrics = e.metrics;
      c.metricsAt = nowSec();
    }
    if (!e.rssi.is_null())
      updateSignal(addr, c, e.radio, e.rssi);
    c.radioPresence = false;
    c.heard = nowSec();
    c.left = 0;
    if (joining && c.mapped) {
      auto data = binding(addr, c, nets.at(service));
      data["type"] = !wasActive ? "join" : moved ? "move" : "refresh";
      if (wasActive)
        data["previous_generation"] = previous;
      if (wasActive && moved) {
        data["previous_ap"] = c.previousAP;
        data["previous_slot"] = c.previousSlot;
      }
      changed(move(data));
    }
  }
  void control(const string &id, const string &packet, time_t wall = time(nullptr),
               long sampled = nowSec()) {
    auto &a = aps.at(id);
    auto &s = *a.session;
    auto m = s.assemble(packet);
    if (m.empty())
      return;
    if (m.size() < 16 || (u(m, 1) >> 3) != 2 || num(m, 13) + 13 != m.size()) {
      ++s.rejected;
      return;
    }
    const auto t = wide(m, 8);
    const int x = u(m, 12);
    if (t == 8 || t == wlanResponseType) {
      auto prior = s.result;
      // Acknowledging a delete may immediately send the next frame. Commit
      // removal first so a failed write cannot advance a partial queue.
      s.ack(m, [&](const string &removed) {
        auto slots = a.managed.slots;
        if (!slots.erase(removed)) return;
        try {
          commit(a.managed.slots, move(slots));
        } catch (const runtime_error &) {
          // Packet dispatch closes the session. Keep the reason visible
          // without writing again or exposing the local state path.
          if (auto work = s.reload.lock()) {
            work->finished(s.completedSteps, true);
            work->reason = "checkpoint";
          }
          journal.add(Log::DeleteUnsaved, id, {}, removed);
          throw;
        }
      });
      if (prior == "pending" && s.result == "failed")
        commandFailure(id, s);
      return;
    }
    if (t == 18) {
      s.q.clear();
      s.last = 0;
      a.activity.observe(wall, sampled, APActivity::Offline);
      invalidate(id);
      return;
    }
    if (t == 3 || t == 5 || t == 11) {
      if (t == 3) {
        if (s.started) s.reload.reset();
        s.statistics = nullptr;
        s.neighbors = {};
        s.multiLinkRequests.clear();
        s.roamingJoin = readRoamingJoin(m);
        s.portBaseline.reset();
        s.joinReport = readCapabilities(m, 16, a.invalidReports, s.joinPorts.emplace(), s.joinModel);
        // Match both live reports. A saved label or an earlier Join cannot
        // qualify the panel. Only explicit selection enables a request.
        const auto &hint = a.hints[a.latest];
        s.clearPanelReports();
        if (a.adopted && a.driver == "legacy" && !cfg.discoveryOnly && hint.panel &&
            hint.fresh(sampled) && sameHost(hint.address, s.remote) && panelJoin(s.joinReport))
          s.panelReports = cfg.legacyReportAPs.count(id) ? PanelReports::Request
                                                       : PanelReports::SingleWlan;
      }
      if (t == 11) {
        try {
          auto report = readRadioState(m);
          if (!report.empty())
            s.observedRadios = move(report);
        } catch (const runtime_error &) {
          ++s.rejected;
        }
      }
      s.phase = t == 3 ? "join" : t == 5 ? "configure" : "change_state";
      const auto errors = s.sendErrors;
      s.sendControl(t == 11 ? msg(12, x) : handshakeReply(
          t, x, ip, a.driver != "modern", s.panelReports == PanelReports::Request));
      if (t == 5 && s.panelReports != PanelReports::None && !s.reportsAfter && s.sendErrors == errors)
        s.reportsAfter = generation;
      return;
    }
    if (t != 9 && t != 13)
      return;
    expireBlocks();
    // A busy AP can lag the policy clock. Recheck cached decisions once
    // per transition, including when tick already advanced a.minute.
    int minute = Window::current(wall);
    if (cfg.scheduled && s.replyMinute != minute) {
      s.recheckAdmissions();
      s.replyMinute = minute;
    }
    auto *retry = t == 9 ? s.cached(m) : nullptr;
    if (retry && !retry->recheck) {
      ++s.duplicates;
      s.sendControl(retry->response);
      return;
    }
    Rules local;
    bool resolved = false;
    auto refusal = [&](const StationEvent &e) {
      if (a.driver == "probe")
        return Log::None;
      if (declined(e.addr))
        return blocks.count(e.addr) ? Log::TemporaryBlock : Log::ControllerList;
      if (cfg.rules.empty())
        return Log::None;
      if (!resolved) {
        cfg.merge(a.profiles, id, a.minute, &local);
        resolved = true;
      }
      auto rule = local.find(slot(e.radio, e.network));
      if (rule == local.end() || !rule->second->declines(e.addr, minute))
        return Log::None;
      return rule->second->window.open(minute) ? Log::WirelessList : Log::ClosedWindow;
    };
    vector<Session::Cached::Admission> decisions;
    vector<StationEvent> newJoins;
    unsigned newRefusals = 0;
    TriggerLookup sources{*this, id, {}};
    EventBatch batch(m, [&](const StationEvent &e) {
      auto reason = refusal(e);
      bool allowed = reason == Log::None;
      bool decisionChanged = !retry;
      bool recorded = false;
      if (retry) {
        const auto &old = retry->admissions.at(decisions.size());
        decisionChanged = allowed != old.allowed;
        recorded = old.recorded;
        if (allowed && !recorded) {
          auto client = clients.find(e.addr);
          if (client == clients.end() || client->second.generation <= retry->generation)
            newJoins.push_back(e);
        }
        if (!allowed && old.allowed) ++newRefusals;
      }
      // Validated single-link decisions only. A Probe has no admission
      // reply. A cached replay is evidence only if the decision changed.
      if (decisionChanged && a.driver != "probe")
        journal.add(allowed ? Log::Allowed : Log::Refused, id, e.addr,
                    slot(e.radio, e.network), reason);
      decisions.push_back({allowed, recorded || allowed});
      return !allowed;
    }, retry ? NeighborReports::SourceCheck{} : ref(sources));
    if (retry) {
      // Re-evaluate the wire answer without replaying moves, departures,
      // metrics or joins already observed in this exact request.
      for (const auto &e : newJoins) station(id, e);
      auto out = batch.reply(x, a.driver == "modern");
      if (out == retry->response) ++s.duplicates;
      s.declined += newRefusals;
      retry->response = move(out);
      retry->admissions = move(decisions);
      retry->recheck = false;
      s.sendControl(retry->response);
      return;
    }
    s.declined += batch.declined;
    s.rejected += batch.rejected;
    if (!(s.operation == "provision" && s.result == "pending")) {
      s.neighbors.update(batch.neighbors, nowSec());
      if (!batch.statistics.is_null()) {
        s.statistics = move(batch.statistics);
        s.statisticsAt = nowSec();
        history.record(id, s.statistics.at("radios"));
      }
    }
    for (int p : batch.elements)
      if (s.elements.size() < 128 || s.elements.count(p))
        ++s.elements[p];
    if (!batch.led.empty())
      a.led = batch.led;
    if (t == 13) {
      for (auto &e : batch.events)
        station(id, e);
      s.sendControl(msg(14, x));
      return;
    }
    if (a.driver == "probe")
      batch.results.clear();
    string out = batch.reply(x, a.driver == "modern");
    for (auto &e : batch.events)
      station(id, e);
    if (s.started && s.configured && a.driver != "probe")
      for (const auto &list : batch.signals)
        observeSignals(id, list, !batch.rejected && !batch.declined &&
                                 (!cfg.scheduled || a.minute == minute));
    s.sendControl(out);
    s.remember(m, out, move(decisions), generation);
    if (!s.started) {
      a.minute = minute;
      a.scheduleRetry = 0;
      s.phase = "run";
      s.started = true;
      a.activity.observe(wall, sampled, APActivity::Connected);
      journal.add(Log::Joined, id, {}, {}, a.driver == "modern" ? Log::Modern :
                  a.driver == "legacy" ? Log::Legacy : Log::Probe);
      if (a.driver == "probe") {
        s.result = "observing";
        return;
      }
      if (a.driver == "modern" && !widthReady(a, cfg)) {
        s.operation = "provision";
        s.result = s.provisionResult = "failed";
        s.provisionFailure = {{"step", "width_unverified"}, {"completed", 0}};
        journal.add(Log::WidthUnverified, id);
        return;
      }
      apply(id, {}, cfg.merge(a.profiles, id, a.minute), true);
    }
  }
  void packet(int fd, SSL_CTX *ctx, string m, sockaddr_storage remote) {
    long now = nowSec();
    if (m.size() >= 21 && m[0] == 0 && wide(m, 8) == 1) {
      auto [d, panel, board] = parseAP(m);
      string id = d["identity"];
      requests++;
      if (!aps.count(id) && aps.size() >= 512)
        return;
      auto &a = aps[id];
      bool moved = a.session && !sameHost(a.session->remote, remote);
      if (moved && (a.online() || !a.session->handshake.waitingForCookie))
        return;
      if (a.adopted && !cfg.discoveryOnly)
        validateDriver(a.driver, d, cfg.merge(a.profiles, id));
      if (moved && a.session->remote.ss_family == remote.ss_family)
        a.closeSession("replaced");
      if (a.session)
        for (auto key : {"model", "hardware", "firmware"})
          if (val(a.info, key) != val(d, key)) {
            a.session->joinPorts.reset();
            a.session->portBaseline.reset();
            a.session->joinModel = {};
          }
      if (a.session && a.discoveryBoard != board) a.session->joinModel = {};
      a.discoveryBoard = board;
      a.discoveryReport = readCapabilities(m, 21, a.invalidReports, a.discoveryPorts, a.discoveryModel);
      if (a.session && !panel) a.session->clearPanelReports();
      a.info = d;
      a.rememberAddress(remote, now, panel);
      if (!a.adopted || cfg.discoveryOnly)
        return;
      string resp = discovery(u(m, 12), ip);
      sendto(fd, resp.data(), resp.size(), 0, (sockaddr *)&remote,
             endpointSize(remote));
      responses++;
      return;
    }
    if (cfg.discoveryOnly || m.size() < 17 ||
        m.substr(0, 4) != word(0x01000000))
      return;
    // Established traffic follows the exact endpoint, even after a
    // conflicting discovery. New handshakes require one fresh claimant,
    // including pending APs when checking ambiguity.
    bool initial = num(m, 7) == 0;
    bool hello = initial && m.size() >= 29 && m[4] == 22 && m[17] == 1;
    auto match = aps.end();
    for (auto it = aps.begin(); it != aps.end(); ++it) {
      const auto &a = it->second;
      if (hello ? !a.claims(remote, now)
                : !a.session || !sameEndpoint(a.session->remote, remote))
        continue;
      if (match != aps.end()) return;
      match = it;
    }
    if (match == aps.end() || !match->second.adopted) return;
    auto &[id, a] = *match;
    if (a.session && sameEndpoint(a.session->remote, remote)) {
      if (!a.session->last || (initial && a.online())) return;
    } else {
      // A stray first flight must not pin a dual-stack AP to the wrong
      // endpoint. Once the handshake progresses, keep that endpoint.
      if (!hello || !a.discovered(remote, now) ||
          (a.session && (a.online() || !a.session->handshake.waitingForCookie)))
        return;
      validateDriver(a.driver, a.info, cfg.merge(a.profiles, id));
      auto next = make_unique<Session>(ctx, fd, remote);
      a.closeSession("replaced");
      invalidate(id);
      a.epoch = ++generation;
      a.session = move(next);
      ++a.attempts;
    }
    try {
      for (auto &data : a.session->receive(m.substr(4)))
        try {
          control(id, data);
        } catch (const runtime_error &e) {
          if (string(e.what()) != "Malformed packet")
            throw;
          ++a.session->rejected;
        }
    } catch (...) {
      a.closeSession("handshake");
      invalidate(id);
      throw;
    }
  }
  void scheduled(time_t t) {
    if (cfg.discoveryOnly || cfg.rebootDay < 0 || t < 1704067200)
      return;
    tm utc{};
    gmtime_r(&t, &utc);
    long day = t / 86400;
    int elapsed = t % 86400 - cfg.rebootSecond;
    if (utc.tm_wday != cfg.rebootDay || lastReboot >= day || elapsed < 0 ||
        elapsed > 2)
      return;
    try {
      commit(lastReboot, day);
    } catch (const exception &) {
      journal.add(Log::RebootDeferred);
      return;
    }
    for (auto &[id, a] : aps)
      if (a.adopted && a.driver != "probe") {
        if (!a.online() || !a.session->started || !a.session->q.empty()) {
          journal.add(Log::RebootSkipped, id);
          continue;
        }
        try {
          a.session->start({msg(17, 0)}, "reboot");
          invalidate(id);
          journal.add(Log::RebootRequested, id);
        } catch (...) {
          journal.add(Log::RebootFailed, id);
        }
      }
  }
  void updateWindow(const string &id, AP &a, int minute, long now) {
    if (a.minute == minute || !cfg.scheduled || !a.adopted || a.driver == "probe" ||
        !a.online() || !a.session->started) {
      a.scheduleRetry = 0;
      a.minute = minute;
      return;
    }
    if (a.scheduleRetry > now)
      return;
    auto before = cfg.merge(a.profiles, id, a.minute);
    auto after = cfg.merge(a.profiles, id, minute);
    if (before != after) {
      if (!a.session->q.empty()) {
        a.scheduleRetry = now + 1;
        return;
      }
      try {
        apply(id, before, after, false);
      } catch (const exception &) {
        journal.add(Log::ScheduleDeferred, id);
        a.scheduleRetry = now + 30;
        return;
      }
      journal.add(Log::ScheduleChanged, id);
    }
    a.minute = minute;
    a.scheduleRetry = 0;
  }
  void tick(time_t wall = time(nullptr), long now = nowSec()) {
    history.flush();
    // Retire idle owners before scheduled actions or retries can transmit.
    for (auto &[id, a] : aps)
      if (a.session && (!a.session->last || now - a.session->last > 120)) {
        a.closeSession("timeout", wall, now);
        invalidate(id);
        journal.add(Log::Closed, id);
      }
    scheduled(wall);
    int minute = Window::current(wall);
    for (auto it = aps.begin(); it != aps.end();) {
      auto &a = it->second;
      updateWindow(it->first, a, minute, now);
      if (!a.adopted && now - a.last > 300) {
        it = aps.erase(it);
        continue;
      }
      if (a.session) {
        try {
          auto previous = a.session->result;
          a.session->tick();
          if (previous != "timed_out" && a.session->result == "timed_out")
            commandFailure(it->first, *a.session);
        } catch (...) {
          a.closeSession("handshake", wall, now);
        }
        if (!a.session) {
          invalidate(it->first);
          journal.add(Log::Closed, it->first);
        }
      }
      if (a.adopted) a.activity.observe(wall, now, a.management(now, cfg.discoveryOnly));
      ++it;
    }
    for (auto it = clients.begin(); it != clients.end();) {
      auto &c = it->second;
      if (c.heard && !c.left && now - c.lastSeen() >= 120) {
        if (c.sampleRadio) {
          journal.add(Log::SignalExpired, c.owner, it->first);
          it = clients.erase(it);
          continue;
        }
        c.left = c.lastSeen() + 120;
        retire(it->first, c, Log::Expired);
      }
      if (c.heard && c.left && now - c.left >= cfg.grace) {
        c.heard = 0;
      }
      if (!c.heard && now - c.left > cfg.retention * 86400L)
        it = clients.erase(it);
      else
        ++it;
    }
  }
};

#include "batch.hpp"

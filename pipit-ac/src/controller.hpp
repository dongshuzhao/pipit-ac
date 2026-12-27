// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "capabilities.hpp"
#include "events.hpp"
#include "history.hpp"
#include <functional>
struct ManagedConfig {
  set<string> slots;
  bool wireless = false;

  bool operator!=(const ManagedConfig &other) const {
    return slots != other.slots || wireless != other.wireless;
  }
};

struct AP {
  J info, discoveryReport;
  int minute = Window::current(time(nullptr));
  long scheduleRetry = 0;
  ManagedConfig managed;
  unsigned invalidReports = 0;
  vector<string> profiles = {"default"};
  bool adopted = false;
  string driver = "probe";
  uint64_t epoch = 0;
  string country, led, desired, name;
  long last = nowSec();
  unique_ptr<Session> session;
  J lastFailure;
  unsigned attempts = 0, failures = 0, timeouts = 0;

  void closeSession(const char *reason) {
    if (session && !session->handshake.complete) {
      auto &h = session->handshake;
      h.finish(reason);
      lastFailure = h.status();
      lastFailure["attempt"] = attempts;
      ++failures;
      if (string(h.failure) == "timeout") ++timeouts;
    }
    session.reset();
  }
  bool online() const { return session && session->ready(); }
};
struct Client {
  string owner, ip, ip6, service;
  uint64_t generation = 0;
  int codec = 0;
  bool reassociated = false, mapped = false;
  int64_t joinedMs = 0;
  J rssi, metrics;
  long metricsAt = 0;
  long heard = 0, left = 0;
  time_t since = 0;
  bool weak = false;
  string previousAP, previousSlot;
  long movedAt = 0, seen5 = 0, signalAt = 0;
  unsigned moves = 0;
};
struct Controller {
  Config cfg;
  string state, ip;
  RateHistory history;
  map<string, AP> aps;
  map<string, Client> clients;
  map<string, string> aliases;
  long lastReboot = -1;
  deque<J> events;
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
  void retire(const string &addr, Client &c, const char *reason) {
    if (c.mapped && c.generation)
      changed({{"type","leave"}, {"reason",reason}, {"mac",addr},
               {"ap",c.owner}, {"slot",c.service}, {"generation",c.generation}});
    c.mapped = false;
    c.generation = 0;
  }
  J binding(const string &addr, const Client &c, const J &net) const {
    return {{"source","capwap"}, {"ap",c.owner}, {"session",aps.at(c.owner).epoch},
            {"generation",c.generation}, {"joined_ms",c.joinedMs}, {"mac",addr},
            {"slot",c.service}, {"ssid",net.at("ssid")}, {"vlan",net.at("vlan")},
            {"age",nowSec() - c.heard}};
  }
  uint64_t generation = 0;
  int requests = 0, responses = 0;
  string instance;
  J configReload;
  Controller(Config config, string path, string address)
      : cfg(move(config)), state(path), ip(address),
        history(path + ".history", cfg.persistHistory) {
    unsigned char nonce[8];
    require(RAND_bytes(nonce, sizeof nonce) == 1, "No session identifier");
    for (auto b : nonce)
      instance += hex2(b);
    if (!fs::exists(state))
      return;
    J data = J::parse(ifstream(state));
    aliases = data.value("aliases", map<string, string>{});
    lastReboot = data.value("last_reboot", -1L);

    for (auto &[id, d] : data.at("devices").items()) {
      require(mac(rawmac(id)) == id);
      auto &a = aps[id];
      a.info = d.at("info");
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
      a.profiles = d.at("profiles").get<vector<string>>();
      a.profiles.erase(remove_if(a.profiles.begin(), a.profiles.end(),
                                 [&](auto &p) { return !cfg.groups.count(p); }),
                       a.profiles.end());
      validateDriver(a.driver, val(a.info, "model"), cfg.merge(a.profiles, id));
    }
  }
  void save() {
    J data = {{"devices", J::object()},
              {"version", 2},
              {"aliases", aliases},
              {"last_reboot", lastReboot}};
    for (auto &[id, a] : aps)
      if (a.adopted)
        data["devices"][id] = {
            {"info", a.info},   {"driver", a.driver}, {"country", a.country},
            {"led", a.desired},  {"name", a.name},     {"profiles", a.profiles},
            {"managed_slots", a.managed.slots}, {"managed_wireless", a.managed.wireless}};
    saveFile(state, data.dump(-1, ' ', false, J::error_handler_t::replace));
  }
  void event(string id, string title) {
    events.push_back(
        {{"time", time(nullptr)}, {"identity", id}, {"title", title}});
    if (events.size() > 40)
      events.pop_front();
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

  J capabilityWarnings(const AP &a, const Nets &nets, bool legacy) const {
    J warnings = J::array();
    if (!legacy && !widthReady(a, cfg))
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
        auto settings = cfg.settings(val(a.info, "identity"), radio);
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

  void clearReplies() {
    for (auto &[id, a] : aps)
      if (a.session)
        a.session->recent.clear();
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
      clearReplies();
  }
  bool declined(const string &addr) const {
    return blocks.count(addr) || cfg.deny.count(addr) ||
           (!cfg.allow.empty() && !cfg.allow.count(addr));
  }
  J status() {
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
    vector<string> names;
    for (auto &[k, _] : cfg.groups)
      names.push_back(k);
    for (auto &[id, a] : aps) {
      J d = a.info;
      if (a.adopted && rates.count(id))
        d["rate_history"] = move(rates.at(id));
      d["invalid_capabilities"] = a.invalidReports;
      const auto &report = capabilities(a);
      if (!report.is_null())
        d["capabilities"] = report;
      d.update({{"status", a.adopted ? "adopted" : "pending"},
                {"driver", a.driver},
                {"session", a.epoch},
                {"profiles", a.profiles},
                {"connected", a.online()},
                {"led", a.led},
                {"name", a.name},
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
            {{"identity", id}, {"idle_seconds", nowSec() - a.session->last}});
      }
      Rules local;
      auto nets = cfg.merge(a.profiles, id, a.minute, &local);
      d["scheduled_off"] = J::array();
      for (auto &[key, rule] : local)
        if (!rule->window.open(a.minute))
          d["scheduled_off"].push_back(key);
      d["schedule_deferred"] = a.scheduleRetry != 0;
      if (a.session && !a.session->provisionFailure.is_null() && a.driver != "probe") {
        J restore = J::array(), remove = J::array();
        for (auto &[key, net] : nets)
          restore.push_back(key);
        for (auto &[key, unused] : recoverySlots(a, {}, nets, a.driver == "legacy"))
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
      // Only managed slots are eligible for recovery. A fresh report can
      // corroborate activity but silence never establishes deletion.
      if (a.adopted && a.driver != "probe") {
        d["warnings"] = capabilityWarnings(a, nets, a.driver == "legacy");
        set<string> keys = a.managed.slots;
        for (const auto &entry : nets) keys.insert(entry.first);
        for (const auto &entry : d.at("apply_slots").items()) keys.insert(entry.key());
        d["reconciliation"] = J::array();
        for (const auto &key : keys) {
          J row = {{"slot",key}, {"desired",nets.count(key) != 0}};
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
                                 {"max_sta", net.at("max_sta")},
                                 {"isolate", net.at("isolate")}});
      for (auto &[mac, c] : clients)
        if (c.owner == id && c.heard) {
          d["stations"].push_back(
              {{"mac", mac},
               {"ip", c.ip},
               {"ipv6", c.ip6},
               {"metrics", c.metrics},
               {"metrics_age",
                c.metricsAt ? J(nowSec() - c.metricsAt) : J(nullptr)},
               {"evidence", c.left         ? "left"
                            : c.generation ? "join"
                                           : "sample"},
               {"element", c.codec},
               {"reassociated", c.reassociated},
               {"generation", c.generation},
               {"mapped", c.mapped && !c.left},
               {"age", nowSec() - c.heard},
               {"name", aliases.count(mac) ? aliases.at(mac) : ""},
               {"since", c.since},
               {"weak", c.weak},
               {"vlan", nets.count(c.service) ? nets.at(c.service).at("vlan")
                                              : J(nullptr)},
               {"slot", c.service},
               {"ssid",
                nets.count(c.service) ? val(nets.at(c.service), "ssid") : ""},
               {"signal_age", c.signalAt ? J(nowSec() - c.signalAt) : J(nullptr)},
               {"rssi", c.rssi}});
          auto &sta = d["stations"].back();
          if (c.moves)
            sta["movement"] = {{"count",c.moves}, {"ap",c.previousAP},
                               {"slot",c.previousSlot}, {"age",nowSec()-c.movedAt}};
          // A comparison is advisory. Never steer, reject or expose credentials.
          if (c.mapped && c.seen5 && nowSec()-c.seen5 < 1800 &&
              c.signalAt && nowSec()-c.signalAt < 120 && c.rssi >= -65 &&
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
        }
      devices.push_back(d);
    }
    return {{"devices", devices},
            {"temporary_blocks", temporary},
            {"allowlist_active", !cfg.allow.empty()},
            {"ipv6", cfg.ipv6},
            {"history_persistent", cfg.persistHistory},
            {"history_error", history.error},
            {"discovery_only", cfg.discoveryOnly},
            {"config_reload", configReload},
            {"instance", instance},
            {"sessions", sessions},
            {"profiles", names},
            {"events", events},
            {"countries", countries},
            {"counters",
             {{"discovery_requests", requests},
              {"discovery_responses", responses}}}};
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
    aps.at(id).session->recent.clear();
    aps.at(id).session->start(move(q));
  }

  void startProvision(const string &id, Queue q) {
    auto &a = aps.at(id);
    require(a.session->q.empty(), "AP busy");
    auto known = plannedConfig(a, q);
    if (known != a.managed) {
      swap(a.managed, known);
      try {
        save();
      } catch (...) {
        swap(a.managed, known);
        throw;
      }
    }
    queueProvision(id, move(q));
  }

  void reload(Config next) {
    require(cfg.ipv6 == next.ipv6, "Restart to change IPv6 transport");
    require(cfg.device == next.device, "Restart to change device");
    map<string, Queue> work;
    map<string, ManagedConfig> managed;
    map<string, vector<string>> names;
    for (auto &[id, a] : aps)
      if (a.adopted) {
        auto &list = names[id];
        for (auto &p : a.profiles)
          if (next.groups.count(p))
            list.push_back(p);
        validateDriver(a.driver, val(a.info, "model"), next.merge(list, id));
        auto before = cfg.merge(a.profiles, id, a.minute), after = next.merge(list, id, a.minute);
        bool radioChange = a.driver == "modern" &&
                           (cfg.settings(id, 1) != next.settings(id, 1) ||
                            cfg.settings(id, 2) != next.settings(id, 2));
        if (next.discoveryOnly || a.driver == "probe" || !a.online() ||
            !a.session->started)
          continue;
        const auto &result = a.session->provisionResult;
        if (before == after && !radioChange && result != "failed" &&
            result != "timed_out")
          continue;
        require(a.session->q.empty(), "AP busy, retry reload");
        bool legacy = a.driver == "legacy", full = !a.session->configured;
        require(legacy || widthReady(a, next), "160 MHz needs a matching join report");
        auto &q = work[id];
        q = provision(next, recoverySlots(a, before, after, legacy),
                      after, id, a.country, legacy, full, radioChange || a.managed.wireless);
        if (full && !a.desired.empty())
          q.push_back(ledMsg(a.desired));
        managed[id] = plannedConfig(a, q);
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
      clearReplies();
    if (history.persistent != next.persistHistory) {
      history.persistent = next.persistHistory;
      history.dirty = true;
      history.error = !history.persistent && unlink(history.path.c_str()) && errno != ENOENT;
    }
    cfg = move(next);
    if (cfg.discoveryOnly)
      for (auto &[id, a] : aps) {
        a.session.reset();
        invalidate(id);
      }
    for (auto &[id, q] : work)
      queueProvision(id, move(q));
  }
  string ledMsg(string v) {
    return msg(7, 230, tlv(37, string(6, 0) + tlv(57, word(v == "on"))));
  }
  void apply(const string &id, const Nets &old, const Nets &nets, bool full) {
    auto &a = aps.at(id);
    require(a.driver != "probe" && a.online() && a.session->started,
            "Managed session required");
    validateDriver(a.driver, val(a.info, "model"), nets);
    bool legacy = a.driver == "legacy";
    require(legacy || widthReady(a, cfg), "160 MHz needs a matching join report");
    const auto &result = a.session->provisionResult;
    full = full || result == "failed" || result == "timed_out";
    Queue q = provision(cfg, recoverySlots(a, old, nets, legacy), nets,
                        id, a.country, legacy, full, a.managed.wireless);
    if (full && !a.desired.empty())
      q.push_back(ledMsg(a.desired));
    startProvision(id, move(q));
  }
  J associations() {
    J active = J::array();
    for (auto &[id, a] : aps) {
      if (!a.online() || !a.session->configured || a.driver == "probe")
        continue;
      auto nets = cfg.merge(a.profiles, id, a.minute);
      for (auto &[addr, c] : clients) {
        if (c.owner != id || !c.heard || c.left || !c.generation || !c.mapped ||
            !nets.count(c.service))
          continue;
        active.push_back(binding(addr, c, nets.at(c.service)));
      }
    }
    return {{"instance", instance}, {"sequence",sequence}, {"associations", move(active)}};
  }
  J call(const J &r) {
    string op = val(r, "method"), id = val(r, "identity"), v = val(r, "value");
    if (op == "status")
      return status();
    if (op == "preview") {
      require(aps.count(id), "Unknown AP");
      auto &a = aps.at(id);
      string driver = v.empty() ? a.driver : v;
      validateDriver(driver, val(a.info, "model"), cfg.merge(a.profiles, id));
      auto nets = cfg.merge(a.profiles, id, a.minute);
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
            for (int r = 1; r <= 2; ++r) {
              auto settings = cfg.settings(id, r);
              J safe = {{"radio", r}};
              for (auto key : {"mode", "bandwidth", "power", "channel", "radio_max_sta", "airtime", "radio_isolate",
                               "ofdma", "twt", "vhtmubfer", "beacon_intv", "dtim_period",
                               "rssi_weak_kick", "rssi_weak_restrict",
                               "rssi_weak_kick_val", "rssi_weak_restrict_val"})
                if (settings.contains(key))
                  safe[key] = settings.at(key);
              radios.push_back(move(safe));
            }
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
      } else
        blocks.erase(id);
      clearReplies();
      return {{"ok", true}};
    }
    if (op == "rename" || op == "client_name") {
      require(count_if(v.begin(), v.end(),
                       [](unsigned char c) { return (c & 192) != 128; }) <=
                      50 &&
                  none_of(v.begin(), v.end(),
                          [](unsigned char c) { return c < 32; }),
              "Maximum 50 characters");
      if (op == "client_name") {
        require(clients.count(id) || aliases.count(id), "Unknown client");
        if (v.empty())
          aliases.erase(id);
        else
          aliases[id] = v;
        save();
        return {{"ok", true}};
      }
    }
    require(aps.count(id), "Unknown AP");
    auto &a = aps.at(id);
    if (op == "adopt" || op == "driver") {
      require(a.adopted == (op == "driver"), "Check adoption state");
      string driver = v.empty() ? "probe" : v;
      validateDriver(driver, val(a.info, "model"), cfg.merge(a.profiles, id));
      require(driver == "probe" || !a.session || a.session->q.empty(),
              "AP busy");
      a.driver = driver;
      a.session.reset();
      invalidate(id);
      a.adopted = true;
    } else {
      require(a.adopted, "AP not adopted");
      if (a.driver == "probe")
        require(op == "forget" || op == "rename",
                "Probe mode blocks AP commands");
      if (op == "rename")
        a.name = v;
      else if (op == "default_led" && (v.empty() || v == "on" || v == "off"))
        a.desired = v;
      else if (op == "forget" && v == id) {
        invalidate(id);
        a.session.reset();
        a.lastFailure = nullptr;
        a.attempts = a.failures = a.timeouts = 0;
        history.forget(id);
        a.adopted = false;
        a.driver = "probe";
        a.profiles = {"default"};
        a.managed = {};
        a.country = a.desired = a.name = "";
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
        validateDriver(a.driver, val(a.info, "model"), cfg.merge(names, id));
        auto nets = cfg.merge(names, id, a.minute);
        auto before = cfg.merge(a.profiles, id, a.minute);
        if (a.session && !cfg.rules.empty())
          a.session->recent.clear();
        if (before != nets && a.online() && a.session->started)
          apply(id, before, nets, false);
        a.profiles = names;
      } else if (op == "reapply") {
        apply(id, {}, cfg.merge(a.profiles, id, a.minute), true);
      } else if (op == "country") {
        require(find(countries.begin(), countries.end(), v) != countries.end(),
                "Unsupported country");
        require(a.driver == "modern" && (!a.session || a.session->q.empty()),
                "Requires idle modern AP");
        a.country = v;
        if (a.online() && a.session->started)
          apply(id, {}, cfg.merge(a.profiles, id, a.minute), true);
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
    save();
    event(id, op);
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
        retire(addr, c, "invalidated");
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
    const auto service = slot(e.radio, e.network);
    if (e.kind == Evidence::Leave) {
      if (it != clients.end() && it->second.owner == id &&
          it->second.service == service && !it->second.left) {
        it->second.left = nowSec();
        retire(addr, it->second, "departure");
      }
      return;
    }
    if (clients.size() >= 4096 && it == clients.end())
      return;
    auto &c = clients[addr];
    bool moved = c.owner != id || c.service != service;
    bool joining = e.kind == Evidence::Join;
    if (!joining && ((c.heard && moved) ||
                     (c.left && (c.heard || nowSec() - c.left < 120))))
      return;
    const bool wasActive = c.mapped && c.generation && c.heard && !c.left;
    const auto previous = c.generation;
    Nets nets;
    if (joining) {
      auto &ap = aps.at(id);
      if (ap.session->configured && ap.driver != "probe")
        nets = cfg.merge(ap.profiles, id, ap.minute);
      if (wasActive && !nets.count(service))
        retire(addr, c, "unmapped");
    }
    if (!c.heard || moved || c.left) {
      event(addr,
            (wasActive && moved ? "Moved to " : "Connected to ") + id + " " + service);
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
    if (!e.rssi.is_null()) {
      bool weak = cfg.monitor && e.radio >= 1 && e.radio <= 2 &&
                  e.rssi <= cfg.warn[e.radio - 1];
      if (weak && !c.weak)
        event(addr, "Weak signal on " + id);
      c.weak = weak;
      c.rssi = e.rssi;
      c.signalAt = nowSec();
    }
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
  void control(const string &id, const string &packet) {
    auto &a = aps.at(id);
    auto &s = *a.session;
    auto m = s.assemble(packet);
    if (m.empty())
      return;
    if (m.size() < 16 || (u(m, 1) >> 3) != 2 || num(m, 13) + 13 != m.size()) {
      ++s.rejected;
      return;
    }
    int t = u(m, 11), x = u(m, 12);
    if (t == 8 || t == 2) {
      auto prior = s.result;
      if (auto removed = s.ack(m); !removed.empty() && a.managed.slots.erase(removed)) {
        try {
          save();
        } catch (...) {
          a.managed.slots.insert(removed);
          throw;
        }
      }
      if (prior == "pending" && s.result == "failed")
        event(id, "AP rejected " + s.operation + " (" + to_string(s.lastCode) +
                      ")");
      return;
    }
    if (t == 18) {
      s.q.clear();
      s.last = 0;
      invalidate(id);
      return;
    }
    if (t == 3 || t == 5 || t == 11) {
      if (t == 3) {
        s.statistics = nullptr;
        s.multiLinkRequests.clear();
        s.joinReport = readCapabilities(m, 16, a.invalidReports);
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
      s.sendControl(t == 11 ? msg(12, x)
                            : handshakeReply(t, x, ip, a.driver != "modern"));
      return;
    }
    if (t != 9 && t != 13)
      return;
    expireBlocks();
    if (cfg.scheduled && a.minute != Window::current(time(nullptr)))
      s.recent.clear();
    if (t == 9 && s.repeat(m))
      return;
    Rules local;
    bool resolved = false;
    EventBatch batch(m, [&](const StationEvent &e) {
      if (a.driver == "probe")
        return false;
      if (declined(e.addr))
        return true;
      if (cfg.rules.empty())
        return false;
      if (!resolved) {
        cfg.merge(a.profiles, id, a.minute, &local);
        resolved = true;
      }
      auto rule = local.find(slot(e.radio, e.network));
      return rule != local.end() && rule->second->declines(e.addr, Window::current(time(nullptr)));
    });
    s.declined += batch.declined;
    s.rejected += batch.rejected;
    if (!batch.statistics.is_null() &&
        !(s.operation == "provision" && s.result == "pending")) {
      s.statistics = move(batch.statistics);
      s.statisticsAt = nowSec();
      history.record(id, s.statistics.at("radios"));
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
    s.sendControl(out);
    s.remember(m, out);
    if (!s.started) {
      a.minute = Window::current(time(nullptr));
      a.scheduleRetry = 0;
      s.phase = "run";
      s.started = true;
      event(id, "Joined (" + a.driver + ")");
      if (a.driver == "probe") {
        s.result = "observing";
        return;
      }
      if (a.driver == "modern" && !widthReady(a, cfg)) {
        s.operation = "provision";
        s.result = s.provisionResult = "failed";
        s.provisionFailure = {{"step", "width_unverified"}, {"completed", 0}};
        event(id, "160 MHz needs a matching join report");
        return;
      }
      apply(id, {}, cfg.merge(a.profiles, id, a.minute), true);
    }
  }
  void packet(int fd, SSL_CTX *ctx, string m, sockaddr_storage remote) {
    string addr = endpointIP(remote);
    if (m.size() >= 21 && m[0] == 0 && m[11] == 1) {
      auto d = parseAP(m);
      string id = d["identity"];
      requests++;
      if (!aps.count(id) && aps.size() >= 512)
        return;
      auto &a = aps[id];
      if (a.online() && val(a.info, "source_ip") != addr)
        return;
      if (a.adopted && !cfg.discoveryOnly)
        validateDriver(a.driver, val(d, "model"), cfg.merge(a.profiles, id));
      a.discoveryReport = readCapabilities(m, 21, a.invalidReports);
      a.info = d;
      a.info["source_ip"] = addr;
      a.last = nowSec();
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
    // Never choose an arbitrary adopted identity when two share an IP.
    if (count_if(aps.begin(), aps.end(), [&](const auto &entry) {
          return entry.second.adopted &&
                 val(entry.second.info, "source_ip") == addr;
        }) != 1)
      return;
    for (auto &[id, a] : aps)
      if (a.adopted && val(a.info, "source_ip") == addr) {
        bool hello =
            m.size() > 17 && m[4] == 22 && m[17] == 1 && num(m, 7) == 0;
        if (hello &&
            (!a.session || !sameEndpoint(a.session->remote, remote) ||
             a.online())) {
          validateDriver(a.driver, val(a.info, "model"),
                         cfg.merge(a.profiles, id));
          invalidate(id);
          a.epoch = ++generation;
          a.closeSession("replaced");
          a.session = make_unique<Session>(ctx, fd, remote);
          ++a.attempts;
        }
        if (!a.session || !sameEndpoint(a.session->remote, remote))
          return;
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
        return;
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
    lastReboot = day;
    save();
    for (auto &[id, a] : aps)
      if (a.adopted && a.driver != "probe") {
        if (!a.online() || !a.session->started || !a.session->q.empty()) {
          event(id, "Scheduled reboot skipped (offline or busy)");
          continue;
        }
        try {
          a.session->start({msg(17, 0)}, "reboot");
          invalidate(id);
          event(id, "Scheduled reboot requested");
        } catch (...) {
          event(id, "Scheduled reboot failed");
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
        event(id, "WLAN schedule deferred");
        a.scheduleRetry = now + 30;
        return;
      }
      event(id, "WLAN schedule changed");
    }
    a.minute = minute;
    a.scheduleRetry = 0;
  }
  void tick() {
    auto wall = time(nullptr);
    history.flush();
    scheduled(wall);
    int minute = Window::current(wall);
    long now = nowSec();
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
            event(it->first, "Timeout during " + a.session->operation);
          if (now - a.session->last > 120)
            a.closeSession("timeout");
        } catch (...) {
          a.closeSession("handshake");
        }
        if (!a.session) {
          invalidate(it->first);
          event(it->first, "Session closed");
        }
      }
      ++it;
    }
    for (auto it = clients.begin(); it != clients.end();) {
      auto &c = it->second;
      if (c.heard && !c.left && now - c.heard >= 120) {
        c.left = c.heard + 120;
        retire(it->first, c, "expired");
      }
      if (c.heard && c.left && now - c.left >= cfg.grace) {
        event(it->first, "Disconnected");
        c.heard = 0;
      }
      if (!c.heard && now - c.left > cfg.retention * 86400L)
        it = clients.erase(it);
      else
        ++it;
    }
  }
};

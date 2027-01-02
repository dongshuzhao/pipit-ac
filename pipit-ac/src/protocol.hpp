// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include <algorithm>
#include <arpa/inet.h>
#include <charconv>
#include <deque>
#include <ctime>
#include <fstream>
#include <iostream>
#include <lzma.h>
#include <nlohmann/json.hpp>
#include <openssl/err.h>
#include <openssl/rand.h>
#include <openssl/ssl.h>
#include <set>
using namespace std;
using J = nlohmann::json;
void require(bool ok, string error = "Malformed packet") {
  if (!ok)
    throw runtime_error(error);
}
string byte1(unsigned v) { return string(1, char(v)); }
string be(int v) { return byte1(v >> 8) + byte1(v); }
string word(uint32_t v) { return be(v >> 16) + be(v); }
unsigned u(const string &s, size_t i) { return uint8_t(s.at(i)); }
unsigned num(const string &s, size_t i) { return u(s, i) * 256 + u(s, i + 1); }
uint32_t wide(const string &s, size_t i) {
  return (num(s, i) << 16) | num(s, i + 2);
}
string hexbin(string s) {
  string b;
  require(s.size() % 2 == 0);
  for (size_t i = 0; i < s.size(); i += 2)
    b += byte1(stoul(s.substr(i, 2), nullptr, 16));
  return b;
}
string hex2(unsigned v) {
  char a[3];
  snprintf(a, 3, "%02x", v & 255);
  return a;
}
string mac(string b) {
  require(b.size() == 6);
  string m;
  for (unsigned char c : b)
    m += (m.empty() ? "" : ":") + hex2(c);
  return m;
}
string rawmac(string s) {
  s.erase(remove(s.begin(), s.end(), ':'), s.end());
  require(s.size() == 12);
  return hexbin(s);
}
string tlv(unsigned t, string s) {
  require(s.size() < 65536);
  return be(t) + be(s.size()) + s;
}
vector<pair<int, string>> fields(const string &s, size_t i) {
  vector<pair<int, string>> r;
  while (i + 4 <= s.size()) {
    auto n = num(s, i + 2);
    require(i + 4 + n <= s.size());
    r.emplace_back(num(s, i), s.substr(i + 4, n));
    i += 4 + n;
  }
  require(i == s.size());
  return r;
}
string fixedstr(string s, int n) {
  s.resize(n);
  return s;
}
// CAPWAP control types include the three-byte enterprise number.
constexpr uint32_t wlanResponseType = 0x0033dd02u;
string msg(int t, int id, string body = "", bool wlan = false) {
  require(body.size() < 65533);
  return hexbin("001043000000000000") + (wlan ? be(0x33dd) : be(0)) + byte1(t) +
         byte1(id) + be(body.size() + 3) + byte1(0) + body;
}
#include "templates.hpp"
const string model = "TL-R470GP-AC", fw = "1.3.0 Build 260520 Rel.57841";
const vector<string> countries = {"CN", "HK", "TW", "SG",
                                  "JP", "US", "DE", "FR"};
string descriptor() {
  return hexbin("001201000004003202010004123456780005001c") + fixedstr(fw, 28) +
         hexbin("1234567800040011") + fixedstr(model + " v7.0", 17);
}
string discovery(int id, string ip) {
  return hexbin("001043000000000000000002") + byte1(id) + hexbin("008e00") +
         tlv(4, model) + tlv(1, descriptor()) +
         hexbin("04180005000000002f04180005010000003f") + tlv(10, ip + be(4)) +
         tlv(5, byte1(0) + model + byte1(0));
}
// Label-matched discovery profiles. The board model number is a product
// field, not necessarily the database ID. Keep reported text separate.
constexpr auto panelHint = "TL-AP306I-PoE";
constexpr auto xap1800Hint = "TL-XAP1800GI-PoE";
constexpr auto xap1800Build = "1.0.11 Build 20220704 Rel.57012";
constexpr unsigned xap1800Board = 0x01976d4d;
// Neither a saved label nor a previous board observation can qualify a
// new connection. Keep the current packet's evidence separate.
struct Discovery {
  J info;
  bool panel;
  uint32_t board;
};
Discovery parseAP(const string &s) {
  require(s.size() >= 21 && s[0] == 0 && (u(s, 1) >> 3) == 2 && wide(s, 8) == 1);
  J d = {{"model", ""}, {"hardware", ""}, {"firmware", ""}};
  bool candidate = num(s, 13) == s.size() - 13;
  unsigned boards = 0, models = 0, descriptors = 0, hardware = 0, builds = 0, modelCode = 0;
  unsigned vendor0 = 0, vendor26 = 0;
  for (auto &[t, v] : fields(s, 21)) {
    if (t == 38) {
      ++boards;
      candidate &= v.size() >= 4 && wide(v, 0) == 0x12345678;
    }
    if (t == 0) candidate = false;
    if ((t == 38 || t == 0) && v.size() >= 4)
      for (auto &[k, b] : fields(v, 4)) {
        if (k == 0) {
          ++models;
          if (b.size() == 4) modelCode = wide(b, 0);
          else candidate = false;
        }
        if (k == 4) {
          require(b.size() == 6 && !(u(b, 0) & 1) && b != string(6, 0),
                  "Invalid board MAC");
          require(!d.contains("base_mac") || d.at("base_mac") == mac(b),
                  "Conflicting board MACs");
          d["base_mac"] = mac(b);
        }
        if (k == 2 || k == 3) {
          candidate = false; // Competing version source.
          d[k == 2 ? "hardware" : "firmware"] = b.substr(0, b.find(char(0)));
        }
      }
    if (t == 37) {
      if (v.size() < 10 || wide(v, 0) != 0x12345678 || num(v, 8) != v.size()-10)
        candidate = false;
      else if (num(v, 6) == 0) ++vendor0;
      else if (num(v, 6) == 26) ++vendor26;
      else candidate = false;
      // Only the structured reader may interpret an AP database report.
      // In particular, do not find "TL-" in an unrelated attribute or
      // promote a name from a malformed or foreign report to driver input.
      if (v.size() >= 8 && num(v, 6) == 81)
        continue;
      auto p = v.find("TL-");
      if (p != string::npos) {
        size_t e = p;
        while (e < v.size() && u(v, e) >= 32)
          e++;
        d["model"] = v.substr(p, e - p);
      }
    }
    if (t == 39) {
      ++descriptors;
      size_t p = 6;
      while (p + 8 <= v.size()) {
        auto k = num(v, p + 4), n = num(v, p + 6);
        p += 8;
        require(p + n <= v.size());
        if (k == 0) ++hardware;
        if (k == 1) ++builds;
        if (k == 0 && n == 4)
          d["hardware"] = to_string(num(v, p)) + "." + to_string(num(v, p + 2));
        if (k == 1 && n == 14) {
          char b[96];
          snprintf(b, sizeof b, "%u.%u.%u Build %04u%02u%02u Rel.%u", num(v, p),
                   num(v, p + 2), num(v, p + 4), num(v, p + 6), u(v, p + 8),
                   u(v, p + 9), num(v, p + 12));
          d["firmware"] = b;
        }
        p += n;
      }
      candidate &= p == v.size();
    }
  }
  const bool textless = candidate && boards == 1 && models == 1 && descriptors == 1 &&
                        hardware == 1 && builds == 1 && vendor0 == 1 && vendor26 == 1 &&
                        d["model"] == "";
  const bool panel = textless && modelCode == 0x2a126218 && d["hardware"] == "3.0" &&
                     d["firmware"] == "1.0.9 Build 20200812 Rel.2603";
  if (panel)
    d["discovery_model_hint"] = panelHint;
  else if (textless && modelCode == xap1800Board && d["hardware"] == "1.0" &&
           d["firmware"] == xap1800Build)
    d["discovery_model_hint"] = xap1800Hint;
  require(d.contains("base_mac"), "Missing board MAC");
  d["identity"] = d["base_mac"];
  return {move(d), panel, boards == 1 && models == 1 ? modelCode : 0};
}
string patch(string m, string ip, string country = "") {
  size_t p = 16;
  for (auto &[k, v] : fields(m, 16)) {
    p += 4;
    if ((k == 10 || k == 30 || k == 2) && v.size() >= 4)
      m.replace(p, 4, ip);
    if (k == 1 && v.size() == 73)
      m.replace(p, 73, descriptor());
    if (k == 1046 && v.size() == 16 && !country.empty())
      m.replace(p + 12, 4, country + " " + byte1(0));
    p += v.size();
  }
  return m;
}
string val(const J &r, string key, string fallback = "") {
  if (!r.contains(key))
    return fallback;
  auto &v = r.at(key);
  return v.is_string() ? v.get<string>() : v.dump();
}
int number(string s, int lo, int hi) {
  int x = 0;
  auto end = s.data() + s.size();
  auto ret = from_chars(s.data(), end, x);
  require(ret.ec == errc() && ret.ptr == end && x >= lo && x <= hi,
          "Expected integer " + to_string(lo) + ".." + to_string(hi));
  return x;
}
string slot(int r, int w) {
  return "radio" + to_string(r) + "_wlan" + to_string(w);
}
using Nets = map<string, J>;
using SlotSources = map<string, pair<string, string>>;
string deviceId(string id) {
  require(id.size() == 17 &&
              id.find_first_not_of("0123456789abcdefABCDEF:") == string::npos,
          "Invalid MAC");
  for (auto &c : id)
    c = tolower(c);
  require(mac(rawmac(id)) == id, "Invalid MAC");
  return id;
}
// Weekly UTC windows. Day 1 is Monday, day 7 is Sunday. Overnight
// windows belong to the day on which they open.
struct Window {
  int days = 0, start = 0, stop = 0;
  static int current(time_t t) {
    if (t < 1704067200)
      return -1;
    tm utc{};
    gmtime_r(&t, &utc);
    return ((utc.tm_wday + 6) % 7 * 24 + utc.tm_hour) * 60 + utc.tm_min;
  }
  explicit Window(const string &spec) {
    if (spec.empty())
      return;
    auto at = spec.find('@');
    require(at >= 1 && at <= 7 && spec.size() == at + 12 &&
                spec.find_first_not_of("0123456789", at+1) == at+3 &&
                spec.find_first_not_of("0123456789", at+4) == at+6 &&
                spec.find_first_not_of("0123456789", at+7) == at+9 &&
                spec.find_first_not_of("0123456789", at+10) == string::npos &&
                spec[at+3] == ':' && spec[at+6] == '-' && spec[at+9] == ':',
            "Use 1234567@HH:MM-HH:MM in UTC");
    for (size_t i = 0; i < at; ++i) {
      int day = number(spec.substr(i, 1), 1, 7) - 1;
      require(!(days & (1 << day)), "Repeated weekday");
      days |= 1 << day;
    }
    auto minute = [&](size_t p) {
      return 60 * number(spec.substr(p, 2), 0, 23) + number(spec.substr(p+3, 2), 0, 59);
    };
    start = minute(at+1);
    stop = minute(at+7);
    require(start != stop, "Empty WLAN window");
  }
  bool open(int minute) const {
    if (!days)
      return true;
    if (minute < 0)
      return false;
    int day = minute / 1440, now = minute % 1440;
    if (start > stop && now < stop)
      day = (day+6) % 7;
    return (days & (1 << day)) && (start < stop ? now >= start && now < stop
                                               : now >= start || now < stop);
  }
};

set<string> macList(const J &r, const string &key) {
  set<string> list;
  if (!r.contains(key))
    return list;
  auto ids = r.at(key);
  if (ids.is_string())
    ids = J::array({ids});
  require(ids.is_array() && ids.size() <= 256, "Invalid MAC list");
  for (auto &entry : ids) {
    require(entry.is_string(), "Invalid MAC address");
    auto addr = deviceId(entry.get<string>());
    const auto bytes = rawmac(addr);
    require(bytes != string(6, 0) && !(u(bytes, 0) & 1) &&
                list.insert(addr).second, "Invalid or repeated MAC address");
  }
  return list;
}

struct Rule {
  Window window;
  set<string> allow, deny;
  explicit Rule(const J &row)
      : window(val(row, "schedule")), allow(macList(row,"allow_mac")),
        deny(macList(row,"deny_mac")) {}
  bool declines(const string &addr, int minute) const {
    return !window.open(minute) || deny.count(addr) || (!allow.empty() && !allow.count(addr));
  }
};
using Rules = map<string, const Rule *>;

struct Config {
  map<pair<string,string>, Rule> rules;
  bool scheduled = false;
  // AP wireless document codes differ from the controller database.
  static bool channelInBand(int radio, int channel) {
    static const set<int> five = {36, 40, 44, 48, 52, 56, 60,
                                 64, 149, 153, 157, 161, 165};
    return radio == 1 ? channel >= 1 && channel <= 13 : five.count(channel) > 0;
  }
  static void validateRadio(const J &d) {
    int mode = stoi(val(d, "mode")), bw = stoi(val(d, "bandwidth"));
    if (mode < 3 || mode == 5)
      require(bw == 1, "Legacy wireless modes require fixed 20 MHz");
    if (bw < 2)
      return;
    require(bw != 5 || stoi(val(d, "channel")) < 149, "Check 160 MHz channel");
    require(bw < 3 || mode == 8 || mode == 10, "80/160 MHz require 5 GHz AC or AX");
    require(val(d, "channel") != "165", "Channel 165 requires 20 MHz or auto");
  }
  set<string> deny, allow, legacyReportAPs;
  map<pair<string, int>, J> overrides;
  int rebootDay = -1, rebootSecond = 0;
  int warn[2] = {-65, -70};
  bool monitor = false, discoveryOnly = false, ipv6 = false, persistHistory = false;
  string dtlsVersion = "1.0";
  J settings(string ap, int r) const {
    auto d =
        radio.at("radio_entry").at(r - 1).at("radio_entry_" + to_string(r));
    auto it = overrides.find({ap, r});
    if (it != overrides.end())
      d.update(it->second);
    return d;
  }
  J previewRadio(const string &ap, int r) const {
    auto values = settings(ap, r);
    J safe = {{"radio", r}};
    for (auto key : {"mode", "bandwidth", "power", "channel", "radio_max_sta", "airtime", "radio_isolate",
                     "ofdma", "twt", "vhtmubfer", "beacon_intv", "dtim_period",
                     "rssi_weak_kick", "rssi_weak_restrict",
                     "rssi_weak_kick_val", "rssi_weak_restrict_val"})
      if (values.contains(key))
        safe[key] = values.at(key);
    return safe;
  }
  string device;
  int grace = 15, retention = 7;
  map<string, Nets> groups{{"default", {}}};
  J radio = J::parse(radioJSON);
  // A review supplies change markers instead of credentials. Only the live
  // loader validates keys. A projected config never reaches a writer.
  explicit Config(const J &rows, const Config *reviewBase = nullptr) {
    set<pair<string, int>> seen;
    for (auto &r : rows) {
      string type = val(r, ".type", val(r, "type"));
      if (type == "controller") {
        require(device.empty() && val(r, ".name", "main") == "main",
                "Invalid controller");
        device = val(r, "interface");
        ipv6 = number(val(r, "ipv6", "0"), 0, 1);
        persistHistory = number(val(r, "persist_history", "0"), 0, 1);
        discoveryOnly = number(val(r, "discovery_only", "0"), 0, 1);
        dtlsVersion = val(r, "dtls_version", "1.0");
        require(dtlsVersion == "1.0" || dtlsVersion == "1.2",
                "Invalid DTLS version");
        deny = macList(r, "deny_mac");
        allow = macList(r, "allow_mac");
        legacyReportAPs = macList(r, "legacy_report_aps");
        monitor = number(val(r, "monitor", "0"), 0, 1);
        for (int i = 0; i < 2; i++)
          warn[i] = number(
              val(r, "warn" + to_string(i + 1), to_string(warn[i])), -95, -60);
        if (number(val(r, "reboot", "0"), 0, 1)) {
          rebootDay = number(val(r, "day"), 0, 6);
          auto t = val(r, "reboot_time");
          require(t.size() == 8 && t[2] == ':' && t[5] == ':',
                  "Expected HH:MM:SS UTC");
          rebootSecond = 3600 * number(t.substr(0, 2), 0, 23) +
                         60 * number(t.substr(3, 2), 0, 59) +
                         number(t.substr(6), 0, 59);
        }
        grace = number(val(r, "grace", "15"), 0, 600);
        retention = number(val(r, "retention", "7"), 1, 365);
      } else if (type == "wlan") {
        string name = val(r, "profile"), s = val(r, "slot"),
               ssid = val(r, "ssid"), key = val(r, "key");
        require(!name.empty() && name.size() <= 32 &&
                    name.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHI"
                                           "JKLMNOPQRSTUVWXYZ0123456789_-") ==
                        string::npos,
                "Invalid profile");
        auto available = [&](const string &k) {
          return k.size() == 12 && k[5] >= '1' && k[5] <= '2' &&
                 k[11] >= '1' && k[11] <= '7' &&
                 k == slot(k[5] - '0', k[11] - '0') && !groups[name].count(k);
        };
        require(available(s), "Invalid or repeated slot");
        const string second = val(r, "slot_5g");
        if (!second.empty())
          require(s[5] == '1' && available(second) && second[5] == '2',
                  "Dual-band WLAN requires a free slot on each band");
        bool enabled = number(val(r, "enabled", "1"), 0, 1);
        require(!ssid.empty() && ssid.size() <= 32 &&
                    (reviewBase || (!enabled && key.empty()) ||
                     (key.size() >= 8 && key.size() <= 63)),
                "Check SSID and passphrase length");
        if (reviewBase) {
          require(!r.contains("key") && r.at("credential_changed").is_boolean(), "Invalid review");
          // Keep equality local. An empty key on a proposed active WLAN
          // compares unequal to every valid credential in the running config.
          auto group = reviewBase->groups.find(name);
          if (r.at("credential_changed") == false && group != reviewBase->groups.end() &&
              group->second.count(s))
            key = val(group->second.at(s), "key");
        }
        bool mixed = val(r, "auth") == "sae-mixed";
        require(!mixed || val(r, "cipher", "aes") == "aes",
                "WPA2/WPA3 mixed mode requires AES");
        map<string, int> auth{
            {"sae-mixed", 3}, {"wpa", 1}, {"wpa2", 2}, {"auto", 3}},
            cipher{{"aes", 2}, {"tkip", 1}, {"auto", 0}};
        set<string> targets;
        if (r.contains("aps")) {
          auto list = r.at("aps");
          if (list.is_string())
            list = J::array({list});
          require(list.is_array(), "Expected AP list");
          for (auto &target : list)
            targets.insert(deviceId(target.get<string>()));
        }
        int rekey = number(val(r, "rekey", "86400"), 0, 2147483647);
        require(!rekey || rekey >= 30,
                "Key interval must be zero or at least 30 seconds");
        groups[name][s] = {
            {"aps", targets},
            {"rekey", to_string(rekey)},
            {"max_sta", number(val(r, "max_sta", "0"), 0, 128)},
            {"isolate", to_string(number(val(r, "isolate", "0"), 0, 1))},
            {"ssid", ssid},
            {"key", key},
            {"enabled", enabled},
            {"hidden", number(val(r, "hidden", "0"), 0, 1)},
            {"vlan", number(val(r, "vlan", "0"), 0, 4094)},
            {"security", mixed ? 4 : 1},
            {"auth", auth.at(val(r, "auth", "wpa2"))},
            {"cipher", cipher.at(val(r, "cipher", "aes"))}};
        Rule rule(r);
        if (rule.window.days || !rule.allow.empty() || !rule.deny.empty()) {
          scheduled |= rule.window.days != 0;
          rules.emplace(make_pair(name, s), rule);
          if (!second.empty())
            rules.emplace(make_pair(name, second), rule);
        }
        // Expand before profile merging so targeting, disabled reservations,
        // reload comparisons and recovery work exactly as for individual WLANs.
        if (!second.empty())
          groups[name].emplace(second, groups[name].at(s));
      } else if (type == "radio") {
        int id = number(val(r, "radio"), 1, 2);
        string ap = val(r, "ap");
        if (!ap.empty())
          ap = deviceId(ap);
        require(seen.insert({ap, id}).second, "Repeated AP radio");
        J &dst =
            ap.empty()
                ? radio["radio_entry"][id - 1]["radio_entry_" + to_string(id)]
                : overrides[{ap, id}];
        if (dst.is_null())
          dst = J::object();
        auto mode = val(r, "mode"), width = val(r, "width"), power = val(r, "power");
        if (!mode.empty()) {
          static const map<string, int> low{{"b",0},{"g",1},{"bg",2},{"n",3},{"bgn",4},{"bgnax",9}};
          static const map<string, int> high{{"a",5},{"n",6},{"an",7},{"anac",8},{"anacax",10}};
          const auto &codes = id == 1 ? low : high;
          require(codes.count(mode), "Check wireless mode and band");
          dst["mode"] = to_string(codes.at(mode));
        }
        if (!width.empty()) {
          static const map<string, string> widths{
              {"auto","0"}, {"20","1"}, {"40","2"}, {"80","3"}, {"160","5"}};
          require(width != "160" || !ap.empty(), "160 MHz requires an individual AP");
          require(widths.count(width), "Invalid channel width");
          dst["bandwidth"] = widths.at(width);
        }
        if (!power.empty())
          dst["power"] = to_string(number(power, 1, 10));
        auto ch = val(r, "channel");
        if (!ch.empty()) {
          int c = number(ch, 1, 165);
          require(channelInBand(id, c),
                  "Check channel and band");
          dst["channel"] = to_string(c);
        }
        for (string k : {"airtime", "radio_isolate", "rssi_weak_kick",
                         "rssi_weak_restrict", "ofdma", "twt", "vhtmubfer",
                         "beacon_intv", "dtim_period", "radio_max_sta",
                         "rssi_weak_kick_val", "rssi_weak_restrict_val"}) {
          auto s = val(r, k);
          if (s.empty())
            continue;
          if (k == "ofdma" || k == "twt" || k == "vhtmubfer")
            dst[k] = number(s, 0, 1) ? "on" : "off";
          else
            dst[k] =
                to_string(k == "beacon_intv"               ? number(s, 50, 1000)
                          : k == "dtim_period"             ? number(s, 1, 255)
                          : k == "radio_max_sta"           ? number(s, 1, 128)
                          : k.find("_val") != string::npos ? number(s, -95, 0)
                                                           : number(s, 0, 1));
        }
      } else
        throw runtime_error("Unknown section");
    }
    // Validate merged settings independently of UCI section order.
    for (int r : {1, 2})
      validateRadio(settings("", r));
    for (const auto &[key, opts] : overrides)
      validateRadio(settings(key.first, key.second));
    require(!device.empty() && device.size() <= 15, "Check interface");
  }
  Nets merge(const vector<string> &names, const string &ap,
             int minute = -2, Rules *local = nullptr, SlotSources *sources = nullptr) const {
    Nets n;
    for (auto &name : names) {
      require(groups.count(name), "Unknown profile");
      for (auto &[s, w] : groups.at(name)) {
        auto &targets = w.at("aps");
        if (!targets.empty() &&
            find(targets.begin(), targets.end(), ap) == targets.end())
          continue;
        string k = s;
        for (int i = 1; n.count(k); i++) {
          require(i <= 7, "No free WLAN slot");
          k = slot(s[5] - 48, i);
        }
        n[k] = w;
        if (sources) sources->emplace(k, make_pair(name, s));
        // Resolve policy after slot relocation. Keep rules out of wire data.
        auto rule = rules.find({name,s});
        if (rule != rules.end() && w.at("enabled").get<bool>()) {
          if (local)
            local->emplace(k, &rule->second);
          if (minute != -2 && !rule->second.window.open(minute))
            n[k]["enabled"] = false;
        }
      }
    }
    for (auto it = n.begin(); it != n.end();)
      if (!it->second.at("enabled").get<bool>())
        it = n.erase(it);
      else
        ++it;
    return n;
  }
};
string wlan(string s, int id, const J &w, bool legacy) {
  string pair = byte1(s[5] - 48) + byte1(s[11] - 48);
  if (w.is_null())
    return msg(1, id, tlv(1027, pair), true);
  string key = w.at("key"), h = pair + byte1(128) + string(14, 0) + byte1(1) +
                                byte1(!w.at("hidden").get<int>());
  int limit = w.at("max_sta");
  if (!limit)
    limit = legacy ? 16 : 100;
  // Both PSK codecs use a network type, isolation flag, security option,
  // auth, cipher, group key interval and a length-prefixed PSK.
  string rest = pair + be(w.at("vlan")) + be(limit) + byte1(3) +
                byte1(val(w, "isolate") == "1") + byte1(w.at("security")) +
                byte1(w.at("auth")) + byte1(w.at("cipher")) +
                word(number(val(w, "rekey"), 0, 2147483647)) + be(key.size()) +
                key;
  int codec = legacy ? 9 : 99;
  return msg(1, id,
             tlv(1024, h + val(w, "ssid")) +
                 tlv(37, word(0x12345678) + be(codec) + tlv(codec, rest)),
             true);
}
string configMessage(const Config &cfg, const Nets &nets, string id, int tx) {
  J radio = cfg.radio;
  for (int r = 1; r <= 2; r++)
    radio["radio_entry"][r - 1]["radio_entry_" + to_string(r)] =
        cfg.settings(id, r);
  radio["wlan_serv"] = J::array();
  for (auto &[s, n] : nets) {
    int r = s[5] - 48, i = s[11] - 49;
    string k = to_string((r - 1) * 8 + i + 1), ssid;
    for (unsigned char c : val(n, "ssid")) {
      if (isalnum(c))
        ssid += c;
      else {
        string x = hex2(c);
        for (char &v : x)
          v = toupper(v);
        ssid += "%" + x;
      }
    }
    J service = {{"radio_id", to_string(r)},
                 {"apIdx", to_string(i)},
                 {"serv_id", k},
                 {"enable", "on"},
                 {"ssid", ssid},
                 {"ssidbrd", n.at("hidden") == 1 ? "0" : "1"},
                 {"encryption", val(n, "security")},
                 {"auth", n.at("auth") == 3 ? "0" : val(n, "auth")},
                 {"cipher", val(n, "cipher")},
                 {"key", val(n, "key")},
                 {"vlan_id", val(n, "vlan")},
                 {"desc", ""},
                 {"ssid_code_type", "1"},
                 {"radius_ip", "0.0.0.0"},
                 {"radius_port", "1024"},
                 {"radius_acct_port", "0"},
                 {"radius_pwd", ""},
                 {"key_update_intv", val(n, "rekey")},
                 {"isolate", val(n, "isolate")},
                 {"network_type", "1"},
                 {"bw_ctrl_enable", "0"},
                 {"bw_ctrl_mode", "1"},
                 {"up_limit", "1"},
                 {"down_limit", "1"},
                 {"max_sta", n.at("max_sta") == 0 ? "100" : val(n, "max_sta")},
                 {"wss_support", "0"}};
    radio["wlan_serv"].push_back({{"wlan_serv_" + k, service}});
  }
  auto section = [](string name, string data) {
    return fixedstr(name, 30) + word(data.size()) + data;
  };
  string body = section("wireless", radio.dump());
  require(body.size() <= 65535, "Wireless configuration too large");
  string digest(16, 0);
  require(EVP_Digest(body.data(), body.size(), (unsigned char *)digest.data(),
                     nullptr, EVP_md5(), nullptr) == 1,
          "Config checksum unavailable");
  string raw =
      digest + fixedstr(model + " 7.0", 64) + be(16) + be(body.size()) + body;
  lzma_options_lzma opt{};
  lzma_lzma_preset(&opt, 1);
  opt.dict_size = 4096;
  opt.lc = 0;
  opt.lp = 0;
  opt.pb = 2;
  lzma_filter filters[] = {{LZMA_FILTER_LZMA1, &opt},
                           {LZMA_VLI_UNKNOWN, nullptr}};
  string b(raw.size() * 2 + 512, 0);
  size_t len = 0;
  require(lzma_raw_buffer_encode(filters, nullptr, (uint8_t *)raw.data(),
                                 raw.size(), (uint8_t *)b.data(), &len,
                                 b.size()) == LZMA_OK,
          "LZMA failure");
  string packed = word(raw.size()) + word(21 + len) + hexbin("5a00100000");
  for (int i = 0; i < 8; i++)
    packed += byte1(uint64_t(raw.size()) >> (8 * i));
  packed += b.substr(0, len);
  return msg(
      7, tx,
      tlv(37, string(6, 0) + tlv(118, be(1) + tlv(28, word(3) + rawmac(id) +
                                                          tlv(3, packed)))));
}
using Queue = deque<string>;

// Keep diagnostics and legacy APs independent of mesh/private settings.
bool singleBand(const string &modelName) {
  return modelName.find("TL-AP306I-PoE") != string::npos;
}
void validateDriver(const string &driver, const J &info,
                    const Nets &nets) {
  require(driver == "probe" || driver == "legacy" || driver == "modern",
          "Select probe, legacy or modern");
  if (driver == "probe")
    return;
  if (singleBand(val(info, "model")) || val(info, "discovery_model_hint") == panelHint)
    require(driver == "legacy", "Use the legacy driver for AP306I");
  if (driver == "legacy")
    for (auto &[s, w] : nets) {
      require(w.at("security") == 1,
              "Legacy AP cannot use WPA2/WPA3 mixed mode");
      require(s[5] == '1' && s[11] <= '4' && w.at("max_sta") <= 16,
              "Legacy profile supports radio 1, slots 1-4, up to 16 clients");
    }
}
string handshakeReply(int t, int seq, const string &ip, bool legacy,
                      bool stationReports = false) {
  if (t == 5) {
    string body = tlv(16, hexbin("010078")) + tlv(40, byte1(1)) + tlv(2, ip) +
                  tlv(12, be(0x141e));
    // R5010 Configuration Status Response. This can make association
    // depend on timely controller replies. Never include it by default.
    if (legacy && stationReports)
      body += tlv(37, string(6, 0) + tlv(38, word(0x6f) + word(0x2e)));
    return msg(6, seq, body);
  }
  string body;
  for (auto &[k, v] : fields(patch(JOIN_RESPONSE_TEMPLATE, ip), 16)) {
    if (k == 37 || (legacy && k == 1048 && u(v, 0) == 2))
      continue;
    body += tlv(k, v);
  }
  return msg(4, seq, body);
}
Queue provision(const Config &cfg, const Nets &old, const Nets &nets,
                const string &id, const string &country, bool legacy,
                bool full, bool refreshWireless) {
  Queue q;
  // Restrict radio writes to explicit country selection. Do not replay
  // captured portal, IPTV, password, debug or mesh-control commands.
  if (!legacy && !country.empty() && full)
    for (auto &radio : radioSettings)
      q.push_back(patch(radio, "", country));
  for (auto &[s, n] : old)
    if (!nets.count(s) || nets.at(s) != n)
      q.push_back(wlan(s, 0, nullptr, legacy));
  for (auto &[s, n] : nets)
    if (full || !old.count(s) || old.at(s) != n)
      q.push_back(wlan(s, 0, n, legacy));
  if (!legacy) {
    static const J defaults = J::parse(radioJSON);
    bool hasOverrides = cfg.overrides.count({id, 1}) || cfg.overrides.count({id, 2});
    if (refreshWireless || !nets.empty() || !old.empty() ||
        hasOverrides || cfg.radio != defaults)
      q.push_back(configMessage(cfg, nets, id, 0));
  }
  return q;
}

// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "protocol.hpp"
#include <string_view>

// AP database reports use counted byte-sized TLVs inside a regular vendor TLV.
template <class Visit>
void attributes(const string &data, size_t pos, unsigned count, Visit visit) {
  while (count--) {
    require(pos + 2 <= data.size());
    unsigned k = u(data, pos), n = u(data, pos + 1);
    pos += 2;
    require(pos + n <= data.size());
    visit(k, data.substr(pos, n));
    pos += n;
  }
  require(pos == data.size());
}

J radioLimits(const string &v) {
  require(v.size() >= 4 && u(v, 0) <= 1);
  J r = {{"band_ghz", u(v, 0) ? "5" : "2.4"}};
  static const char *const names[] = {
      nullptr, "max_ssids", "max_stations", "max_tx_power", "min_tx_power",
      "default_tx_power", "ac", nullptr, "default_width_mode", "mhz160",
      "ax", "real_max_tx_power", "real_min_tx_power", "real_default_tx_power",
      "mhz80p80", nullptr, "tx_streams", "rx_streams", "wpa3", nullptr,
      nullptr, "be", "mhz240"};
  attributes(v, 4, u(v, 1), [&](unsigned k, const string &b) {
    if (k >= sizeof(names) / sizeof(*names) || !names[k])
      return;
    auto key = names[k];
    require(!r.contains(key));
    if (k <= 5 || (k >= 11 && k <= 13)) {
      require(b.size() == 2);
      r[key] = num(b, 0);
    } else {
      require(b.size() == 1);
      if (k == 8 || k == 16 || k == 17)
        r[key] = u(b, 0);
      else if (u(b, 0) <= 1)
        r[key] = u(b, 0) == 1;
      else
        require(false); // An unknown flag must never authorize a feature.
    }
  });
  for (int i = 1; i <= 4; ++i)
    require(r.contains(names[i]));
  return r;
}

// A port error must not change radio validation or provisioning decisions.
struct PortReport {
  enum State { Absent, Reported, Invalid, Duplicate } state = Absent;
  unsigned count = 0;
  void add(const string &b) {
    if (state != Absent) state = Duplicate;
    else if (b.size() != 1) state = Invalid;
    else {
      state = Reported;
      count = u(b, 0);
    }
  }
  J value() const {
    if (state == Absent) return nullptr;
    if (state == Invalid) return "invalid";
    if (state == Duplicate) return "duplicate";
    return count;
  }
};

// Exact image evidence. The R5010 path alone cannot certify an AP jack map.
struct PortProfile {
  const char *model, *hardware, *build;
  unsigned product, count, subtype;
  bool checkIptv;
};
const PortProfile *portProfile(const J &info) {
  static const PortProfile profiles[] = {
      {"TL-AP306I-PoE", "3.0", "1.0.6 Build 20200813 Rel.54798", 50732547, 2, 67, true},
      {"TL-XAP3000GI-PoE", "1.0", "1.0.13 Build 20211209 Rel.59759", 1943370824, 1, 48, false},
      {"TL-XAP3000GI-PoE 易展版", "2.0", "1.0.3 Build 20230209 Rel.37843", 1998006637, 1, 48, false}};
  for (const auto &p : profiles)
    if (val(info, "model") == p.model && val(info, "hardware") == p.hardware &&
        val(info, "firmware") == p.build)
      return &p;
  return nullptr;
}

J firmwarePorts(const J &info, const J *join, const J *discovery, bool &mismatch) {
  const auto *p = portProfile(info);
  if (!p) return nullptr;
  for (auto caps : {join, discovery})
    if (caps && !caps->is_null() &&
        (caps->at("model_id") != p->product || caps->at("hardware") != p->hardware)) {
      mismatch = true;
      return nullptr;
    }
  return p->count;
}

J ethernetPorts(J join, J discovery, J firmware, bool mismatch) {
  J count, source;
  bool conflict = false, unsupported = false;
  for (const auto &item : {make_pair("join", join), make_pair("discovery", discovery),
                           make_pair("firmware", firmware)}) {
    if (!item.second.is_number_integer()) continue;
    if (count.is_null()) {
      count = item.second;
      source = item.first;
    }
    conflict |= count != item.second;
    unsupported |= item.second > 4;
  }
  return {{"join", join}, {"discovery", discovery}, {"firmware", firmware},
          {"count", count}, {"source", source}, {"conflict", conflict},
          {"profile_conflict", mismatch},
          {"inferred", !count.is_null() && source != "join"},
          {"unsupported", unsupported}, {"jack_map", nullptr},
          {"supported_modes", nullptr}, {"observed_mode", nullptr}, {"vlan", nullptr}};
}

// Device attribute 1 is the AP database product name. It is optional,
// independent of the radio limits, and never an operator-assigned alias.
// Accept a complete product label only, never a substring of another field.
struct ReportedModel {
  string name;
  bool invalid = false;

  static bool valid(string_view s) {
    if (s.size() > 64 || s.compare(0, 3, "TL-") != 0) return false;
    auto ap = s.find("AP", 3);
    if (ap == string_view::npos || ap > 8 || ap + 2 >= s.size() ||
        s[ap + 2] < '0' || s[ap + 2] > '9') return false;
    constexpr string_view power = "非标PoE";
    for (size_t i = 3; i < s.size();) {
      auto c = s[i];
      if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
          (c >= '0' && c <= '9') || (i > ap + 2 && (c == '-' || c == '/'))) {
        ++i;
        continue;
      }
      if (i < ap + 3) return false;
      if (s[i - 1] == '-' && s.substr(i, power.size()) == power) {
        i += power.size();
        continue;
      }
      auto suffix = s.substr(i + (c == ' '));
      return suffix == "易展版" || suffix == "标准版" ||
             suffix == "易展Turbo版" || suffix == "易展 Turbo版";
    }
    return s.back() != '-' && s.back() != '/';
  }

  // Compare the same two spellings as LuCI, preserving edition suffixes.
  static string comparable(string s) {
    s.erase(remove(s.begin(), s.end(), ' '), s.end());
    for (char &c : s) if (c >= 'a' && c <= 'z') c -= 'a' - 'A';
    if (s == "TL-XAP1807GC-POEDC") return "TL-XAP1807GC-POE/DC";
    return s;
  }

  void add(const string &s) {
    if (invalid || !name.empty() || !valid(s)) {
      name.clear();
      invalid = true;
    } else name = s;
  }
};

J capabilityReport(const string &v, PortReport &ports, ReportedModel &modelName) {
  require(v.size() >= 16 && u(v, 0) <= 1);
  J report = {{"version", u(v, 0)}, {"vendor", u(v, 1)},
              {"hardware", to_string(u(v, 2)) + "." + to_string(u(v, 3))},
              {"model_id", wide(v, 4)}, {"radios", J::array()}};
  attributes(v, 16, u(v, 15), [&](unsigned k, const string &b) {
    if (k == 1 && u(v, 1) == 0) {
      modelName.add(b);
    } else if (k == 4) {
      ports.add(b);
    } else if (k == 7) {
      auto &radios = report["radios"];
      require(radios.size() < 8);
      radios.push_back(radioLimits(b));
    } else if (k == 5 || k == 8 || k == 12 || k == 16) {
      auto key = k == 5 ? "trunk" : k == 8 ? "cloud_upgrade" :
                 k == 12 ? "mesh" : "large_fw_upgrade";
      require(b.size() == 1 && !report.contains(key));
      report[key] = u(b, 0) != 0;
    }
    // Ignore other strings, hardware IDs and unrecognized extensions.
  });
  require(!report["radios"].empty());
  return report;
}

// R5010 inspects three bits in outer Join element 50. Keep just those bits
// for this session, independent of database reports and discovery fallback.
struct RoamingJoin {
  bool present = false, ft18 = false, control25 = false, extra53 = false;
};

RoamingJoin readRoamingJoin(const string &m) {
  RoamingJoin flags;
  // Validate the whole element list, including the tail. A duplicate,
  // wrong size or truncated item makes the observation ambiguous.
  for (size_t p = 16; p < m.size();) {
    if (m.size() - p < 4)
      return {};
    const auto type = num(m, p), length = num(m, p + 2);
    p += 4;
    if (length > m.size() - p)
      return {};
    if (type == 50) {
      if (flags.present || length != 16)
        return {};
      auto bit = [&](unsigned i) {
        return (wide(m, p + 4 * (i / 32)) & (1u << (i % 32))) != 0;
      };
      flags = {true, bit(18), bit(25), bit(53)};
    }
    p += length;
  }
  return flags;
}

// Optional telemetry must never interrupt the handshake.
J readCapabilities(const string &m, size_t start, unsigned &invalid, PortReport &ports,
                   ReportedModel &modelName) {
  ports = {};
  modelName = {};
  J result;
  try {
    for (auto &[t, b] : fields(m, start)) {
      if (t != 37 || b.size() < 8 || wide(b, 0) != 0x12345678 ||
          num(b, 6) != 81)
        continue;
      require(result.is_null() && b.size() >= 10 && num(b, 8) == b.size() - 10);
      result = capabilityReport(b.substr(10), ports, modelName);
      result["source"] = start == 21 ? "discovery" : "join";
    }
  } catch (const runtime_error &) {
    // The second element 81 invalidates the whole observation. A bad
    // device attribute alone leaves the independent radio limits usable.
    ports.state = result.is_null() ? PortReport::Invalid : PortReport::Duplicate;
    modelName = {};
    ++invalid;
    return nullptr;
  }
  return result;
}

// Independent Join evidence on the AP306I V3 panel. Other releases can
// use a different database ID even on the same hardware revision.
bool panelJoin(const J &report) {
  if (!report.is_object() || val(report, "source") != "join" ||
      report.at("version") != 1 || report.at("vendor") != 0 ||
      report.at("model_id") != 0x2a126218 || val(report, "hardware") != "3.0")
    return false;
  const auto &radios = report.at("radios");
  return radios.size() == 1 && radios.at(0).at("band_ghz") == "2.4";
}

// Compare only with the display profile for this exact build. A matching
// Join alone does not establish the model, edition or command support.
bool matchesXap1800Report(const J &report) {
  if (val(report, "source") != "join" || val(report, "hardware") != "1.0" ||
      report.at("model_id") != 26701133)
    return false;
  const auto &radios = report.at("radios");
  return radios.size() == 2 && radios.at(0).at("band_ghz") != radios.at(1).at("band_ghz");
}

// CAPWAP Radio Operational State reported in a Change State Event Request.
J readRadioState(const string &message) {
  J radios = J::array();
  set<unsigned> seen;
  for (const auto &[kind, value] : fields(message, 16)) {
    if (kind != 32)
      continue;
    require(value.size() == 3);
    unsigned radio = u(value, 0);
    require(radio >= 1 && radio <= 31 && seen.insert(radio).second);
    radios.push_back({{"radio", radio}, {"state", u(value, 1)},
                      {"cause", u(value, 2)}});
  }
  return radios;
}

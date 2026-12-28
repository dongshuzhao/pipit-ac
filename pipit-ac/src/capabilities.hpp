// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "protocol.hpp"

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

J capabilityReport(const string &v) {
  require(v.size() >= 16 && u(v, 0) <= 1);
  J report = {{"version", u(v, 0)}, {"vendor", u(v, 1)},
              {"hardware", to_string(u(v, 2)) + "." + to_string(u(v, 3))},
              {"model_id", wide(v, 4)}, {"radios", J::array()}};
  attributes(v, 16, u(v, 15), [&](unsigned k, const string &b) {
    if (k == 7) {
      auto &radios = report["radios"];
      require(radios.size() < 8);
      radios.push_back(radioLimits(b));
    } else if (k == 5 || k == 8 || k == 12 || k == 16) {
      auto key = k == 5 ? "trunk" : k == 8 ? "cloud_upgrade" :
                 k == 12 ? "mesh" : "large_fw_upgrade";
      require(b.size() == 1 && !report.contains(key));
      report[key] = u(b, 0) != 0;
    }
    // Ignore names, hardware IDs and unrecognized extensions.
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
J readCapabilities(const string &m, size_t start, unsigned &invalid) {
  J result;
  try {
    for (auto &[t, b] : fields(m, start)) {
      if (t != 37 || b.size() < 8 || wide(b, 0) != 0x12345678 ||
          num(b, 6) != 81)
        continue;
      require(result.is_null() && b.size() >= 10 && num(b, 8) == b.size() - 10);
      result = capabilityReport(b.substr(10));
      result["source"] = start == 21 ? "discovery" : "join";
    }
  } catch (const runtime_error &) {
    ++invalid;
    return nullptr;
  }
  return result;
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

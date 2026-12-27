// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "session.hpp"

// AP-level interval rates only. No station identifiers or SSIDs. Samples
// never participate in provisioning, online state or channel decisions.
struct RateHistory {
  struct Sample {
    string id;
    int64_t at;
    uint64_t up, down;
  };
  deque<Sample> samples;
  string path;
  bool persistent, dirty = false, error = false;
  long checkpoint = nowSec();

  RateHistory(string file, bool enabled) : path(move(file)), persistent(enabled) {
    if (!enabled) return;
    try {
      if (!fs::exists(path)) return;
      require(fs::file_size(path) < 128 * 1024);
      auto rows = J::parse(ifstream(path));
      require(rows.is_array() && rows.size() <= 1024);
      for (auto &r : rows) {
        require(r.is_array() && r.size() == 4 && r[0].is_string() &&
                r[1].is_number_unsigned() && r[2].is_number_unsigned() &&
                r[3].is_number_unsigned() && r[1] <= INT64_MAX &&
                r[2] <= 8ULL * UINT32_MAX && r[3] <= 8ULL * UINT32_MAX);
        string id = r[0];
        require(deviceId(id) == id);
        add({id, r[1], r[2], r[3]});
      }
      dirty = false;
    } catch (const exception &) {
      samples.clear();
      error = true;
    }
  }
  void prune(int64_t now) {
    if (now < 1704067200) return;
    auto old = samples.size();
    samples.erase(remove_if(samples.begin(), samples.end(), [&](const Sample &s) {
      return s.at > now || now - s.at >= 3600;
    }), samples.end());
    dirty |= old != samples.size();
  }
  void add(Sample s) {
    if (s.at < 1704067200) return;
    for (auto it = samples.rbegin(); it != samples.rend(); ++it)
      if (it->id == s.id) {
        if (s.at / 60 == it->at / 60) samples.erase(next(it).base());
        break;
      }
    samples.push_back(move(s));
    if (samples.size() > 1024) samples.pop_front();
    dirty = true;
  }
  void record(const string &id, const J &radios) {
    if (radios.empty()) return;
    Sample s{id, time(nullptr), 0, 0};
    for (const auto &r : radios) {
      s.up += r.at("up_kbps").get<uint64_t>();
      s.down += r.at("down_kbps").get<uint64_t>();
    }
    add(move(s));
  }
  void forget(const string &id) {
    samples.erase(remove_if(samples.begin(), samples.end(),
                            [&](const Sample &s) { return s.id == id; }), samples.end());
    dirty = true;
    flush(true);
  }
  void flush(bool force = false) {
    if (!persistent || !dirty || (!force && nowSec() - checkpoint < 3600)) return;
    checkpoint = nowSec();
    try {
      prune(time(nullptr));
      J rows = J::array();
      for (auto &s : samples)
        rows.push_back({s.id, s.at, s.up, s.down});
      saveFile(path, rows.dump());
      dirty = error = false;
    } catch (const exception &) {
      error = true;
    }
  }
};

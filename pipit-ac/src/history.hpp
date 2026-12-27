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
    // Restore may be unordered. Keep the newest point per AP per minute
    // and evict by timestamp even after a wall-clock correction.
    auto pos = samples.end();
    while (pos != samples.begin() && prev(pos)->at / 60 >= s.at / 60) {
      --pos;
      if (pos->at / 60 == s.at / 60 && pos->id == s.id) {
        if (pos->at > s.at ||
            (pos->at == s.at && pos->up == s.up && pos->down == s.down)) return;
        samples.erase(pos);
        break;
      }
    }
    samples.insert(upper_bound(samples.begin(), samples.end(), s.at,
                               [](int64_t t, const Sample &p) { return t < p.at; }),
                   move(s));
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
    prune(s.at);
    add(move(s));
  }
  void forget(const string &id) {
    const auto count = samples.size();
    samples.erase(remove_if(samples.begin(), samples.end(),
                            [&](const Sample &s) { return s.id == id; }), samples.end());
    if (count == samples.size()) return;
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

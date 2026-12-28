// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "protocol.hpp"
#include <functional>

// R5010 WTP Event inputs. The AP's station observations (88) and radio
// measurements (93) are separate from the AC's candidate selection (89).
// Retain only counts and signed wire values, never addresses or station state.
class NeighborReports {
public:
  enum class Source { Match, Elsewhere, Unknown };
  using SourceCheck = function<Source(const string &, unsigned, unsigned)>;

private:
  struct Sample {
    unsigned element, radio;
    long at = 0;
    unsigned rows = 0, populated = 0, entries = 0;
    unsigned sourceMatch = 0, sourceElsewhere = 0;
    unsigned load = 0, kind = 0;
    int noise = 0, low = 128, high = -129;

    void signal(int8_t value) {
      low = min(low, int(value));
      high = max(high, int(value));
    }

    bool trigger(const string &v, const SourceCheck &check) {
      if (v.size() < 7 || wide(v, 3) > 200)
        return false;
      load = u(v, 1);
      noise = int8_t(v[2]);
      rows = wide(v, 3);
      size_t pos = 7;
      for (unsigned i = 0; i < rows; ++i) {
        if (pos + 10 > v.size())
          return false;
        unsigned n = u(v, pos + 9);
        if (n > 12 || pos + 10 + 9 * n > v.size())
          return false;
        // Compare the station and its WLAN, never an observed BSSID. Invalid
        // station addresses still count as rows with an unknown source.
        if (check && !(u(v, pos) & 1) && v.compare(pos, 6, string(6, 0)) != 0) {
          auto source = check(mac(v.substr(pos, 6)), radio, u(v, pos + 6));
          sourceMatch += source == Source::Match;
          sourceElsewhere += source == Source::Elsewhere;
        }
        signal(v[pos + 7]); // Station RSSI, never the neighbor RCPI.
        populated += n != 0;
        entries += n;
        pos += 10 + 9 * n;
      }
      return pos == v.size();
    }

    bool rrm(const string &v) {
      if (v.size() < 4 || radio > 31 || num(v, 2) > 32)
        return false;
      kind = u(v, 1);
      rows = num(v, 2);
      size_t pos = 4;
      for (unsigned i = 0; i < rows; ++i) {
        if (pos + 8 > v.size())
          return false;
        unsigned n = u(v, pos + 7);
        pos += 8;
        if (pos + 3 * n > v.size())
          return false;
        populated += n != 0;
        entries += n;
        for (unsigned j = 0; j < n; ++j, pos += 3)
          signal(v[pos + 2]);
      }
      return pos == v.size();
    }

    J summary(long age) const {
      J row = {{"element", element}, {"radio", radio}, {"age", age},
               {"rssi_min", low <= high ? J(low) : J(nullptr)},
               {"rssi_max", low <= high ? J(high) : J(nullptr)}};
      if (element == 88) {
        row["load_pct"] = load <= 100 ? J(load) : J(nullptr);
        row["noise_floor"] = noise;
        row["station_rows"] = rows;
        row["source_match"] = sourceMatch;
        row["source_elsewhere"] = sourceElsewhere;
        row["source_unknown"] = rows - sourceMatch - sourceElsewhere;
        row["with_neighbors"] = populated;
        row["observations"] = entries;
      } else {
        row["neighbor_type"] = kind;
        row["neighbor_rows"] = rows;
        row["with_samples"] = populated;
        row["samples"] = entries;
      }
      return row;
    }
  };
  vector<Sample> latest;

  // Bound both the transient batch and the session independently of input IDs.
  void remember(Sample sample) {
    auto oldest = latest.end();
    unsigned count = 0;
    for (auto it = latest.begin(); it != latest.end(); ++it) {
      if (it->element != sample.element) continue;
      if (++count == 1) oldest = it;
      if (it->radio == sample.radio && it->kind == sample.kind) {
        latest.erase(it);
        latest.push_back(sample);
        return;
      }
    }
    if (count >= 8)
      latest.erase(oldest);
    latest.push_back(sample);
  }

public:
  bool read(unsigned element, const string &v, const SourceCheck &check = {}) {
    if (v.empty() || (element != 88 && element != 93))
      return false;
    Sample sample{element, u(v, 0)};
    if (!(element == 88 ? sample.trigger(v, check) : sample.rrm(v)))
      return false;
    remember(sample);
    return true;
  }

  void update(const NeighborReports &batch, long now) {
    for (auto sample : batch.latest) {
      sample.at = now;
      remember(sample);
    }
  }

  void appendTo(J &device, long now) const {
    for (const auto &sample : latest) {
      long age = now - sample.at;
      if (age >= 0 && age < 120)
        device["neighbor_reports"].push_back(sample.summary(age));
    }
  }
};

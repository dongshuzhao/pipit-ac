// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "protocol.hpp"
#include <array>

// Retained with the AP in RAM only. Two bits record which management
// states occurred in a covered UTC hour. Missing coverage wins over both.
class APActivity {
public:
  static constexpr int hours = 14 * 24;
  enum State : uint8_t { Unknown = 0, Offline = 1, Connected = 2, Interrupted = 3 };

private:
  int64_t wall = 0, steady = 0;
  array<uint8_t, hours / 4> completed{};
  uint8_t current = Unknown, last = Unknown;

  static bool valid(int64_t at) {
    // As for schedules, wait for a plausible clock after boot.
    return at >= 1704067200 && at < 253402214400LL;
  }
  void put(int64_t hour, uint8_t state) {
    auto &cell = completed[hour % hours / 4];
    const unsigned shift = 2 * (hour % 4);
    cell = (cell & ~(3u << shift)) | (state << shift);
  }
  static const char *label(unsigned state) {
    static constexpr const char *names[] = {"unknown", "offline", "connected", "interrupted"};
    return names[state];
  }

public:
  // Sampled by the one-second controller tick and at session transitions,
  // including two changes between ticks. Both clocks have second resolution.
  void observe(int64_t at, int64_t now, State state) {
    if (!valid(at) || at < wall || now < steady) {
      *this = {};
      if (!valid(at)) return;
    }
    const auto elapsed = at - wall, ticks = now - steady;
    // Adjacent steady ticks may straddle zero, one or two UTC second
    // boundaries. A missed steady tick leaves a hole in the observation.
    const bool continuous = wall && ticks <= 1 && elapsed <= ticks + 1;
    const auto previous = wall / 3600, hour = at / 3600;
    if (hour != previous) {
      if (hour - previous >= hours) completed.fill(0);
      else for (auto h = previous; h < hour; ++h)
        put(h, continuous ? current : uint8_t(Unknown));
      // At the exact boundary the new observation belongs only to the
      // new hour. Across a continuous tick carry the prior state to it.
      current = at % 3600 == 0 ? uint8_t(state) : continuous ? last : uint8_t(Unknown);
    } else if (!continuous) {
      current = Unknown;
    }
    if (state == Unknown) current = Unknown;
    else if (current != Unknown) current |= state;
    wall = at;
    steady = now;
    last = state;
  }

  J report(int64_t at, int64_t now, State state) const {
    require(valid(at), "Controller clock unavailable");
    // A request just after the hour may precede the next tick. Project
    // that boundary without letting reads advance or repair the history.
    auto view = *this;
    view.observe(at, now, state);
    const auto start = at / 3600 - hours;
    J rows = J::array();
    for (auto h = start; h < start + hours; ++h) {
      unsigned cell = view.completed[h % hours / 4];
      rows.push_back(label((cell >> (2 * (h % 4))) & 3u));
    }
    return {{"start", start * 3600}, {"as_of", at}, {"hours", move(rows)},
            {"current", label(view.current)}, {"now", label(state)}};
  }
};
static_assert(sizeof(APActivity) <= 104, "Keep AP activity bounded");

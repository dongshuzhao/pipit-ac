// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "protocol.hpp"
#include <array>
#include <memory>
#include <string_view>
#include <type_traits>

// One volatile history per controller instance. Only typed data crosses
// the retention boundary. No references to mutable AP or client state.
class EventJournal {
public:
  static constexpr size_t capacity = 1024, recentLimit = 40, pageLimit = 64;
  static constexpr size_t maxPageBytes = 512 + pageLimit * 512;

  enum Kind : uint8_t {
    Adopt, Driver, Rename, DefaultLed, Forget, Assign, Reapply, Country, Led,
    Reboot, FactoryReset, Joined, Closed, Rejected, BadResult, Timeout,
    RebootDeferred, RebootSkipped, RebootRequested, RebootFailed,
    WidthUnverified, ScheduleDeferred, ScheduleChanged, DeleteUnsaved,
    Reloaded, ReloadFailed, ClientName, Block, Unblock,
    Sample, Report, Join, Move, Departure, Expired, Invalidated, Unmapped,
    Weak, Allowed, Refused, SignalEnd, SignalExpired, KindCount
  };
  enum Detail : uint8_t {
    None, Legacy, Modern, Probe, Provision, Indicator, Restart, Reset,
    TemporaryBlock, ControllerList, WirelessList, ClosedWindow
  };

  struct Address {
    array<uint8_t, 6> bytes{};
    bool present = false;
    Address() = default;
    explicit Address(string_view s) {
      if (s.size() != 17) return;
      for (size_t i = 0; i < bytes.size(); ++i) {
        const char *p = s.data() + 3*i;
        auto r = from_chars(p, p+2, bytes[i], 16);
        if (r.ec != errc() || r.ptr != p+2 || (i && p[-1] != ':')) return;
      }
      present = true;
    }
    string text() const {
      return present ? mac(string(bytes.begin(), bytes.end())) : "";
    }
  };

  struct Slot {
    uint8_t radio = 0, wlan = 0;
    bool present = false;
    Slot() = default;
    explicit Slot(string_view s) {
      if (s.size() < 12 || s.substr(0,5) != "radio") return;
      auto end = s.data() + s.size();
      auto r = from_chars(s.data()+5, end, radio);
      if (r.ec != errc() || string_view(r.ptr, end-r.ptr).substr(0,5) != "_wlan") return;
      auto w = from_chars(r.ptr+5, end, wlan);
      present = w.ec == errc() && w.ptr == end;
    }
    string text() const { return slot(radio, wlan); }
  };

  struct Record {
    uint64_t sequence = 0;
    int64_t at = 0, value = 0;
    Address ap, client, previousAP;
    Slot service, previousSlot;
    Kind kind = Adopt;
    Detail detail = None;
  };
  using Ring = array<Record,capacity>;
  static_assert(is_trivially_copyable_v<Record> && sizeof(Ring) <= 128*1024,
                "Keep the journal compact and self-contained");
  static const char *leaveReason(Kind kind) {
    switch (kind) {
    case Departure: return "departure";
    case Expired: return "expired";
    case Invalidated: return "invalidated";
    case Unmapped: return "unmapped";
    default: return nullptr;
    }
  }

private:
  struct Definition {
    const char *code, *category, *title, *severity;
  };
  // Stable codes are the public contract. Titles retain the old status
  // vocabulary. Append only values decoded from the typed record below.
  static constexpr Definition definitions[] = {
    {"ap.adopt", "ap", "adopt", "info"},
    {"ap.driver", "ap", "driver", "info"},
    {"ap.rename", "ap", "rename", "info"},
    {"ap.default_led", "ap", "default_led", "info"},
    {"ap.forget", "ap", "forget", "info"},
    {"ap.assign", "ap", "assign", "info"},
    {"ap.reapply", "ap", "reapply", "info"},
    {"ap.country", "ap", "country", "info"},
    {"ap.led", "ap", "led", "info"},
    {"ap.reboot", "ap", "reboot", "info"},
    {"ap.factory_reset", "ap", "factory_reset", "info"},
    {"ap.joined", "ap", "Joined", "info"},
    {"ap.closed", "ap", "Session closed", "warning"},
    {"ap.rejected", "ap", "AP rejected ", "error"},
    {"ap.invalid_result", "ap", "Invalid result for ", "error"},
    {"ap.timeout", "ap", "Timeout during ", "error"},
    {"controller.reboot_deferred", "controller", "Scheduled reboot deferred (state write failed)", "error"},
    {"ap.reboot_skipped", "ap", "Scheduled reboot skipped (offline or busy)", "warning"},
    {"ap.reboot_requested", "ap", "Scheduled reboot requested", "info"},
    {"ap.reboot_failed", "ap", "Scheduled reboot failed", "error"},
    {"wlan.width_unverified", "wlan", "160 MHz needs a matching join report", "warning"},
    {"wlan.schedule_deferred", "wlan", "WLAN schedule deferred", "warning"},
    {"wlan.schedule_changed", "wlan", "WLAN schedule changed", "info"},
    {"wlan.delete_unsaved", "wlan", "WLAN deletion acknowledged but not saved", "error"},
    {"controller.reload", "controller", "Configuration reloaded", "info"},
    {"controller.reload_failed", "controller", "Configuration reload failed", "error"},
    {"client.name", "client", "Client name changed", "info"},
    {"client.block", "client", "Temporary block set", "info"},
    {"client.unblock", "client", "Temporary block removed", "info"},
    {"client.sample", "client", "Observed on ", "info"},
    {"client.report", "client", "Unmapped association on ", "info"},
    {"client.join", "client", "Connected to ", "info"},
    {"client.move", "client", "Moved to ", "info"},
    {"client.departure", "client", "Disconnected", "info"},
    {"client.expired", "client", "Association expired", "info"},
    {"client.invalidated", "client", "Association invalidated", "info"},
    {"client.unmapped", "client", "Association no longer mapped", "info"},
    {"signal.weak", "signal", "Weak signal on ", "warning"},
    {"admission.allowed", "admission", "Admission allowed", "info"},
    {"admission.refused", "admission", "Admission refused", "warning"},
    {"client.signal_end", "client", "AP reported no clients on this radio", "info"},
    {"client.signal_expired", "client", "Signal observation expired", "info"}
  };
  static_assert(size(definitions) == KindCount);
  static constexpr const char *details[] = {
    "", "legacy", "modern", "probe", "provision", "led", "reboot", "reset",
    "temporary_block", "controller_list", "wlan_list", "schedule"
  };
  static_assert(size(details) == ClosedWindow+1);

  // Allocate once off the daemon stack. Sequence zero denotes an empty ring.
  unique_ptr<Ring> rows = make_unique<Ring>();
  uint64_t newest = 0;
  // A sequence is ordered even when wall time steps backwards. Keep the
  // maximum overwritten time so a retained page cannot imply full coverage.
  int64_t evictedThrough = 0;
  static uint64_t first(uint64_t end) {
    if (!end) return 0;
    return end > capacity ? end - capacity + 1 : 1;
  }
  static J render(const Record &e, bool recent) {
    const auto &d = definitions[e.kind];
    string ap = e.ap.text(), client = e.client.text(), title = d.title;
    const string detail = details[e.detail];
    switch (e.kind) {
    case Joined: title += " (" + detail + ")"; break;
    case Rejected: title += detail + " (" + to_string(e.value) + ")"; break;
    case BadResult: case Timeout: title += detail; break;
    case Sample: case Report: case Join: case Move:
      title += ap;
      if (e.service.present) title += " " + e.service.text();
      break;
    case Weak: title += ap; break;
    default: break;
    }
    J row = {{"time", e.at}, {"identity", client.empty() ? ap : client}, {"title", move(title)}};
    if (e.service.present && (!recent || e.kind == DeleteUnsaved))
      row["slot"] = e.service.text();
    if (recent) return row;
    row["sequence"] = e.sequence;
    row["code"] = d.code;
    row["category"] = d.category;
    row["severity"] = d.severity;
    if (!ap.empty()) row["ap"] = move(ap);
    if (!client.empty()) row["client"] = move(client);
    if (e.previousAP.present) row["previous_ap"] = e.previousAP.text();
    if (e.previousSlot.present) row["previous_slot"] = e.previousSlot.text();
    if (e.kind == Weak) row["rssi"] = e.value;
    if (e.kind == Rejected) row["result_code"] = e.value;
    if (auto reason = leaveReason(e.kind)) row["reason"] = reason;
    if (e.detail != None)
      row[e.kind == Joined ? "driver" : e.kind == Refused ? "reason" : "operation"] = detail;
    return row;
  }
  // Socket replies serialize one row at a time. In-process callers may
  // request a JSON tree for just the selected slice instead.
  void emit(J &out, string *line, uint64_t high, size_t count, bool recent) const {
    if (line) *line += "\"events\":[";
    else out["events"] = J::array();
    for (size_t i = 0; i < count; ++i) {
      uint64_t seq = recent ? high - (count-1-i) : high-i;
      J row = render((*rows)[(seq-1) % capacity], recent);
      if (line) {
        if (i) *line += ',';
        *line += row.dump();
      } else out["events"].push_back(move(row));
    }
    if (line) *line += ']';
  }
  static uint64_t decimal(string_view s) {
    uint64_t n = 0;
    auto r = from_chars(s.data(), s.data()+s.size(), n);
    require(r.ec == errc() && r.ptr == s.data()+s.size() && n && s.front()!='0',
            "Invalid event cursor");
    return n;
  }

public:
  Record &add(Kind kind, string_view ap = {}, string_view client = {},
              string_view service = {}, Detail detail = None) {
    Record &r = (*rows)[newest % capacity];
    if (r.sequence) evictedThrough = max(evictedThrough, r.at);
    r = {};
    r.sequence = ++newest;
    r.at = time(nullptr);
    r.kind = kind;
    r.ap = Address(ap);
    r.client = Address(client);
    r.service = Slot(service);
    r.detail = detail;
    return r;
  }
  void action(const string &id, const string &op) {
    // Only the fixed AP action names. No user-supplied value is retained.
    for (unsigned i = Adopt; i <= FactoryReset; ++i)
      if (op == definitions[i].title) {
        add(Kind(i), id);
        return;
      }
  }
  size_t retained() const { return size_t(min<uint64_t>(newest,capacity)); }
  J summary() const {
    return {{"capacity",capacity},{"retained",retained()},{"oldest",first(newest)},
            {"newest",newest},{"evicted",newest-retained()}};
  }
  void recent(J &out, string *line = nullptr) const {
    emit(out, line, newest, min(retained(), recentLimit), true);
  }
  J page(const J &request, const string &instance, string *line = nullptr) const {
    for (auto it = request.begin(); it != request.end(); ++it)
      require(it.key()=="method" || it.key()=="limit" || it.key()=="cursor",
              "Unknown event parameter");
    size_t limit = pageLimit;
    if (request.contains("limit")) {
      const auto &n = request.at("limit");
      require(n.is_number_integer() && n >= 1 && n <= pageLimit, "Expected event limit 1..64");
      limit = n.get<size_t>();
    }
    // Cursor = instance : inclusive snapshot end : next sequence (inclusive).
    // Its floor is fixed by the capacity at snapshot time. Later arrivals
    // may remove a suffix but must never enter this traversal.
    uint64_t snapshot = newest, high = newest;
    bool stale = false;
    if (request.contains("cursor")) {
      const auto &v = request.at("cursor");
      require(v.is_string(), "Invalid event cursor");
      string_view cursor = v.get_ref<const string&>();
      if (!cursor.empty()) {
        const auto sep = cursor.find(':',17);
        require(cursor.size() <= 58 && cursor.size() > 18 && cursor[16]==':' &&
                cursor.substr(0,16).find_first_not_of("0123456789abcdef")==string_view::npos &&
                sep != string_view::npos, "Invalid event cursor");
        snapshot = decimal(cursor.substr(17,sep-17));
        high = decimal(cursor.substr(sep+1));
        require(high <= snapshot && high >= first(snapshot), "Invalid event cursor");
        stale = cursor.substr(0,16) != instance;
        if (stale) snapshot = high = 0;
        else require(snapshot <= newest, "Invalid event cursor");
      }
    }
    uint64_t low = first(snapshot), oldest = first(newest);
    uint64_t lost = low && low < oldest ? min(high,oldest-1)-low+1 : 0;
    size_t count = high && high >= oldest ? size_t(min<uint64_t>(limit,high-oldest+1)) : 0;
    string next;
    if (count && high-count >= oldest)
      next = instance + ":" + to_string(snapshot) + ":" + to_string(high-count);
    J out = summary();
    out["evicted_through"] = evictedThrough;
    out["instance"] = instance;
    out["snapshot"] = snapshot;
    out["stale"] = stale;
    out["gap"] = lost != 0;
    out["lost"] = lost;
    out["next"] = move(next);
    if (line) line->reserve(512 + 512*count);
    emit(out, line, high, count, false);
    return out;
  }
};

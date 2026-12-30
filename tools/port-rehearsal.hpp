// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "ethernet.hpp"

// Only the offline recovery runner includes this file. A run has at most
// one hypothetical change and one hypothetical restore. No queue or sender.
namespace ethernet::rehearsal {
constexpr size_t limit = 16384;
void fieldsOnly(const J &row, initializer_list<string> keys) {
  require(row.is_object(), "invalid_fixture");
  for (auto i = row.begin(); i != row.end(); ++i)
    require(find(keys.begin(), keys.end(), i.key()) != keys.end(), "invalid_field");
}

unsigned integer(const J &v, unsigned max) {
  require(v.is_number_integer() && v.get<uint64_t>() <= max, "invalid_number");
  return v.get<unsigned>();
}

struct Reading {
  Baseline base;
  J inventory;
  long now;
};

// Times are ordered synthetic seconds. The active session comes from
// the trace, independently of the session claimed by a readback.
struct Trace {
  Binding current;
  long boundary;

  Reading read(const J &row) {
    fieldsOnly(row, {"target", "session", "join", "observed", "now", "slots"});
    require(row.at("target") == current.ap, "target_changed");
    auto b = exampleBaseline(current.ap);
    b.owner.session = integer(row.at("session"), 3);
    b.observed = integer(row.at("observed"), 86400);
    const long now = integer(row.at("now"), 86400);
    require(b.observed > boundary, "old_observation");
    // Only the immutable profile and jack map come from the named example.
    // Never fill a missing slot from the preview, intended map or last read.
    b.slots.clear();
    const auto &slots = row.at("slots");
    require(slots.is_array() && slots.size() <= 4, "incomplete_baseline");
    for (const auto &v : slots) {
      if (v == "default") b.slots.push_back({Mode::Default});
      else if (v == "unused") b.slots.push_back({Mode::Unused});
      else b.slots.push_back({Mode::Access, integer(v, 4094)});
    }
    const auto join = integer(row.at("join"), 255);
    const auto inventory = ethernetPorts(join, nullptr, b.owner.profile->count, false);
    plan(current, inventory, &b, now, {});
    boundary = now;
    return {move(b), inventory, now};
  }

  Reading step(const J &event, J &record) {
    fieldsOnly(event, {"reply", "rejoin", "readback"});
    const auto reply = val(event, "reply");
    require(reply == "accepted" || reply == "rejected" || reply == "lost", "invalid_reply");
    record["simulated"] = true;
    record["reply"] = reply;
    record["readback"] = "unknown";
    if (event.contains("rejoin")) {
      const auto at = integer(event.at("rejoin"), 86400);
      require(at > boundary, "invalid_rejoin");
      ++current.session;
      boundary = at;
      record["rejoined"] = true;
    }
    require(event.contains("readback") && !event.at("readback").is_null(), "missing_readback");
    return read(event.at("readback"));
  }
};

// Row order never substitutes for the explicit jack-to-slot mapping.
void sameScope(const Baseline &original, const Baseline &sample) {
  require(sample.owner.ap == original.owner.ap && sample.owner.instance == original.owner.instance &&
          sample.owner.profile == original.owner.profile, "target_changed");
  require(sample.verifiedSubtype == original.verifiedSubtype &&
          sample.preserveUnused == original.preserveUnused && sample.jacks == original.jacks,
          "mapping_changed");
}

struct Projection {
  vector<Setting> slots;
  Edits inverse;
};
Projection project(const Baseline &base, const Edits &edits) {
  Projection next{base.slots, {}};
  for (const auto &jack : base.jacks) {
    auto it = edits.find(jack.number);
    if (it == edits.end()) continue;
    auto &slot = next.slots.at(jack.slot - 1);
    if (slot == it->second) continue;
    next.inverse.emplace(jack.number, slot);
    slot = it->second;
  }
  return next;
}

void checkRestore(const Binding &current, const Reading &from, const Projection &next,
                  const Baseline &original) {
  sameScope(original, from.base);
  require(from.base.slots == next.slots, "map_conflict");
  plan(current, from.inventory, &from.base, from.now, next.inverse);
  require(project(from.base, next.inverse).slots == original.slots, "incomplete_restore");
}

bool originalMap(const Baseline &base, const Baseline &original, const Projection &next, J &record) {
  sameScope(original, base);
  if (base.slots == original.slots) {
    record["readback"] = "original";
    return true;
  }
  if (base.slots == next.slots) {
    record["readback"] = "requested";
    return false;
  }
  record["readback"] = "conflict";
  throw runtime_error("map_conflict");
}

J run(const string &input) {
  const J idle = {{"simulated", false}, {"reply", nullptr}, {"rejoined", false}, {"readback", nullptr}};
  J out = {{"synthetic", true}, {"delivery", "none"}, {"device_verified", nullptr}, {"forwarding", nullptr},
           {"phase", "preflight"}, {"state", "blocked"}, {"change", idle}, {"restore", idle}};
  try {
    const auto trace = document(input, limit, 6);
    fieldsOnly(trace, {"synthetic", "target", "draft", "before", "change", "restore"});
    const string name = val(trace, "target");
    require(trace.at("synthetic") == true && isExample(name), "example_required");
    const auto original = exampleBaseline(name);
    const auto edits = parse(name, trace.at("draft").dump());
    Trace timeline{original.owner, original.observed};
    const auto before = timeline.read(trace.at("before"));
    sameScope(original, before.base);
    require(before.base.slots == original.slots, "baseline_changed");
    const auto forward = plan(timeline.current, before.inventory, &before.base, before.now, edits);
    out["subtype"] = forward.at("subtype");
    out["changes"] = forward.at("changes");
    out["preserved_slots"] = forward.at("preserved_slots");
    if (forward.at("changes").empty()) {
      out["state"] = "no_change";
      return out;
    }

    // Dry-run the inverse with today's evidence. This projected map is
    // never a readback. Re-evaluate the inverse on the actual fixture read.
    out["phase"] = "inverse";
    const auto next = project(before.base, edits);
    auto projected = before;
    projected.base.slots = next.slots;
    checkRestore(timeline.current, projected, next, original);

    out["phase"] = "change";
    const auto after = timeline.step(trace.at("change"), out.at("change"));
    if (originalMap(after.base, original, next, out.at("change"))) {
      out["state"] = "original";
      return out;
    }
    out["phase"] = "restore";
    require(trace.contains("restore"), "missing_restore");
    checkRestore(timeline.current, after, next, original);
    const auto last = timeline.step(trace.at("restore"), out.at("restore"));
    out["state"] = originalMap(last.base, original, next, out.at("restore")) ?
                   "restored" : "still_changed";
  } catch (const J::exception &) {
    out["reason"] = "invalid_fixture";
  } catch (const runtime_error &e) {
    out["reason"] = e.what();
  }
  if (out.contains("reason") && out.at("change").at("simulated") == true)
    out["state"] = "unresolved";
  return out;
}

J readFixture(istream &stream) {
  string input(limit + 1, '\0');
  stream.read(input.data(), input.size());
  require(!stream.bad(), "Cannot read port rehearsal");
  input.resize(stream.gcount());
  return run(input);
}
} // namespace ethernet::rehearsal

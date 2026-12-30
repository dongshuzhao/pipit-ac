// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "capabilities.hpp"
#include <optional>

// A preview is a local comparison. No controller queue, serializer or device
// settings are reachable here. Only intent can be decoded from user input.
namespace ethernet {
enum class Mode { Unknown, Default, Access, Unused };
struct Setting {
  Mode mode = Mode::Unknown;
  unsigned vlan = 0;
  bool operator==(const Setting &other) const {
    return mode == other.mode && vlan == other.vlan;
  }
  bool valid() const {
    return mode == Mode::Default ? vlan == 0 :
           mode == Mode::Access && vlan >= 1 && vlan <= 4094;
  }
  J describe() const {
    if (mode == Mode::Default) return {{"mode", "default"}};
    return {{"mode", "access"}, {"vlan", vlan}};
  }
};

using Edits = map<unsigned, Setting>;
constexpr size_t draftLimit = 8192;

// Bound depth and reject duplicate JSON keys before the DOM can replace them.
J document(const string &input, size_t limit, int maxDepth) {
  require(input.size() <= limit && input.find('\0') == string::npos, "invalid_draft");
  vector<set<string>> keys;
  return J::parse(input, [&](int depth, J::parse_event_t event, J &value) {
    require(depth <= maxDepth, "invalid_draft");
    if (event == J::parse_event_t::object_start) keys.emplace_back();
    if (event == J::parse_event_t::key)
      require(keys.back().insert(value.get<string>()).second, "duplicate_key");
    if (event == J::parse_event_t::object_end) keys.pop_back();
    return true;
  });
}

// Native standalone sections use integers. UCI exports use decimal strings.
Edits parse(const string &target, const string &input) {
  require(!target.empty() && target.size() <= 32, "invalid_draft");
  const J rows = document(input, draftLimit, 5);
  const bool uci = rows.is_object();
  if (uci)
    require(rows.size() == 1 && rows.contains("values") && rows["values"].is_object(), "invalid_draft");
  const J &sections = uci ? rows.at("values") : rows;
  require((uci || sections.is_array()) && sections.size() <= 4, "invalid_draft");
  Edits result;
  for (const auto &row : sections) {
    const string type = uci ? ".type" : "type";
    require(row.is_object() && val(row, type) == "ethernet_port", "invalid_section");
    for (auto it = row.begin(); it != row.end(); ++it) {
      const auto &k = it.key();
      if (uci && (k == ".name" || k == ".anonymous" || k == ".index")) continue;
      require(k == type || k == "ap" || k == "jack" || k == "mode" || k == "vlan", "invalid_field");
    }
    require(row.contains("ap") && row.at("ap") == target, "wrong_target");
    auto integer = [&](const char *key, unsigned maxValue, const char *error) {
      require(row.contains(key), error);
      const auto &v = row.at(key);
      require(uci ? v.is_string() : v.is_number_integer(), error);
      const string s = val(row, key);
      unsigned n = 0;
      const auto end = s.data() + s.size();
      const auto parsed = from_chars(s.data(), end, n);
      require(parsed.ec == errc() && parsed.ptr == end && n >= 1 && n <= maxValue, error);
      return n;
    };
    const auto jack = integer("jack", 4, "invalid_jack");
    Setting setting;
    const auto mode = val(row, "mode");
    if (mode == "access")
      setting = {Mode::Access, integer("vlan", 4094, "invalid_vlan")};
    else {
      require(mode == "default" && !row.contains("vlan"), "invalid_mode");
      setting.mode = Mode::Default;
    }
    require(result.emplace(jack, setting).second, "duplicate_jack");
  }
  return result;
}

// The profile pointer names an exact immutable model/revision/build entry.
// A replacement, daemon restart or session rotation retires a prior baseline.
struct Binding {
  string ap, instance;
  uint64_t session;
  const PortProfile *profile;
};
struct Jack {
  unsigned number, slot;
  bool front, access, clear;
  bool operator==(const Jack &other) const {
    return number == other.number && slot == other.slot && front == other.front &&
           access == other.access && clear == other.clear;
  }
};
struct Baseline {
  Binding owner;
  long observed;
  unsigned verifiedSubtype;
  vector<Jack> jacks;
  vector<Setting> slots;
  bool preserveUnused;
};

// AP306I checks the AC's outgoing Join Response. Never consult the AP's
// Join Request for this decision. An absent or ambiguous flag is unknown.
std::optional<bool> responseIptv(const string &reply) {
  if (reply.size() < 16 || wide(reply, 8) != 4 || num(reply, 13) + 13 != reply.size())
    return {};
  std::optional<bool> result;
  try {
    for (const auto &[key, v] : fields(reply, 16)) {
      if (key != 50) continue;
      if (result.has_value() || v.size() != 16) return {};
      result = (wide(v, 0) & (1u << 23)) != 0;
    }
  } catch (const runtime_error &) {
    return {};
  }
  return result;
}

J plan(const Binding &current, const J &inventory, const Baseline *base,
       long now, const Edits &edits) {
  const auto *p = current.profile;
  require(current.session && !current.instance.empty() && !current.ap.empty(), "no_session");
  require(p && p->count >= 1 && p->count <= 4, "unknown_build");
  require(inventory.at("join") == p->count && inventory.at("firmware") == p->count &&
          (inventory.at("discovery").is_null() || inventory.at("discovery") == p->count) &&
          inventory.at("count") == p->count && inventory.at("source") == "join" &&
          inventory.at("inferred") == false && inventory.at("unsupported") == false &&
          inventory.at("conflict") == false && inventory.at("profile_conflict") == false,
          "check_inventory");
  if (p->checkIptv) {
    const auto advertised = responseIptv(handshakeReply(3, 0, string(4, 0), true));
    require(advertised.has_value(), "unknown_join_response");
    require(!*advertised, "join_response_iptv");
  }
  require(base, "unverified_mapping");
  const auto &b = *base;
  require(b.owner.ap == current.ap && b.owner.instance == current.instance &&
          b.owner.session == current.session && b.owner.profile == p, "baseline_changed");
  // Local preview freshness policy, independent of the AP session timeout.
  require(b.observed > 0 && now >= b.observed && now - b.observed <= 30, "stale_baseline");
  // R5010 uses one 32-bit value or four 16-bit slots. A count does not
  // authorize a format, a clear value or padding on a specific AP.
  const unsigned width = p->count == 1 ? 1 : 4;
  require(p->subtype == (width == 1 ? 48u : 67u) && b.verifiedSubtype == p->subtype,
          "unverified_format");
  require(b.jacks.size() == p->count && b.slots.size() == width, "incomplete_baseline");
  set<unsigned> mapped, used;
  J ports = J::array(), changes = J::array(), preserved = J::array();
  for (const auto &jack : b.jacks) {
    require(jack.front && jack.number && jack.number <= 4 && jack.slot && jack.slot <= width &&
            mapped.insert(jack.number).second && used.insert(jack.slot).second, "unsafe_map");
    const auto &before = b.slots[jack.slot - 1];
    require(before.valid(), "incomplete_baseline");
    const auto it = edits.find(jack.number);
    const auto &after = it == edits.end() ? before : it->second;
    require(after.valid(), "invalid_mode");
    if (!(before == after)) {
      if (after.mode == Mode::Default) require(jack.clear, "clear_unverified");
      else require(jack.access, "access_unverified");
      changes.push_back(jack.number);
    }
    ports.push_back({{"jack", jack.number}, {"slot", jack.slot},
                     {"access", jack.access}, {"clear", jack.clear},
                     {"current", before.describe()}, {"after", after.describe()}});
  }
  for (const auto &edit : edits)
    require(mapped.count(edit.first), "unknown_jack");
  for (unsigned i = 1; i <= width; ++i) {
    if (used.count(i)) continue;
    // Unused is an explicit observation with no VID. It is never encoded as zero.
    require(b.preserveUnused && b.slots[i-1].mode == Mode::Unused && b.slots[i-1].vlan == 0,
            "unknown_unused_slot");
    preserved.push_back(i);
  }
  return {{"state", "preview"}, {"subtype", p->subtype}, {"ports", ports},
          {"changes", changes}, {"preserved_slots", preserved}};
}

J preview(const Binding &current, const J &inventory, const Baseline *base, long now,
          const string &input) {
  J result;
  try {
    result = plan(current, inventory, base, now, parse(current.ap, input));
  } catch (const J::exception &) {
    result = {{"state", "blocked"}, {"reason", "invalid_data"}};
  } catch (const runtime_error &e) {
    result = {{"state", "blocked"}, {"reason", e.what()}};
  }
  result["delivery"] = "none";
  result["synthetic"] = false;
  return result;
}

// These invented bindings exist only inside an explicit offline example.
// Never import evidence from a draft, a saved AP or a caller's status JSON.
bool isExample(const string &name) {
  return name == "example-one" || name == "example-panel" || name == "example-four";
}
Baseline exampleBaseline(const string &name) {
  require(isExample(name), "Unknown port example");
  static const PortProfile one{"example-one", "demo", "fixture", 0, 1, 48, false},
      panel{"example-panel", "demo", "fixture", 0, 2, 67, false},
      four{"example-four", "demo", "fixture", 0, 4, 67, false};
  const auto *p = name == one.model ? &one : name == panel.model ? &panel : &four;
  const Binding binding{name, "offline", 1, p};
  const Setting lan{Mode::Default}, unused{Mode::Unused};
  Baseline base{binding, 1, p->subtype, {}, {}, false};
  if (p == &one) {
    base.jacks = {{1, 1, true, true, false}};
    base.slots = {{Mode::Access, 10}};
  } else if (p == &panel) {
    base.jacks = {{1, 2, true, true, false}, {2, 1, true, true, true}};
    base.slots = {{Mode::Access, 20}, lan, unused, unused};
    base.preserveUnused = true;
  } else {
    base.jacks = {{1, 2, true, true, false}, {2, 1, true, true, true},
                  {3, 4, true, false, false}, {4, 3, true, true, false}};
    base.slots = {{Mode::Access, 20}, lan, {Mode::Access, 40}, lan};
  }
  return base;
}
J example(const string &name, const string &input) {
  const auto base = exampleBaseline(name);
  const auto count = base.owner.profile->count;
  J result = preview(base.owner, ethernetPorts(count, nullptr, count, false), &base, 2, input);
  result["synthetic"] = true;
  return result;
}
} // namespace ethernet

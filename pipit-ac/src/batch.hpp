// SPDX-License-Identifier: GPL-3.0-only
#pragma once

// Included after Controller. This is a projection of a complete draft, never
// an executable plan. No review, secret, session reference or token is stored.
namespace batch {
using Source = pair<string, string>;
// Same exact builds as catalog.needsTemplateCheck(). Neither a family
// name nor an icon is evidence about the Modern wireless document.
bool noTemplateHandler(const J &info, const J &caps) {
  string model = val(info, "model");
  for (char &c : model)
    if (c >= 'a' && c <= 'z') c -= 'a'-'A';
  if (model == "TL-XAP1807GC-POEDC") model = "TL-XAP1807GC-POE/DC";
  auto match = [&](const char *name, const char *revision, const char *build, unsigned product) {
    return model == name && val(info, "hardware") == revision && val(info, "firmware") == build &&
           (caps.is_null() || (val(caps,"hardware") == revision && caps.at("model_id") == product));
  };
  return match("TL-XAP1800GI-POE", "1.0", "1.0.9 Build 20211202 Rel.58279", 26701133) ||
         match("TL-XAP1807GC-POE/DC", "1.0", "1.0.7 Build 20211202 Rel.60892", 1323088867) ||
         match("TL-AP1200GI-POE", "3.0", "1.0.4 Build 20200812 Rel.43255", 1649372156);
}

struct Draft {
  set<string> selected;
  map<string, J> ports;
  set<Source> policies, credentials;
  bool disabled = false, rebind = false, global = false;
  J rows = J::array();

  Draft(const Controller &ac, const J &input) {
    require(input.is_object() && input.size() == 2 && input.dump().size() <= 14336);
    const auto &selection = input.at("selection");
    require(selection.is_object() && selection.size() == 1);
    auto adopted = [&](const string &id) {
      return ac.aps.count(id) && ac.aps.at(id).adopted;
    };
    if (selection.contains("aps")) {
      const auto &aps = selection.at("aps");
      require(aps.is_array() && aps.size() <= 512);
      for (const auto &entry : aps) {
        auto id = entry.get<string>();
        require(adopted(id) && selected.insert(id).second);
      }
    } else {
      const auto group = val(selection, "group");
      const bool all = selection.contains("all") && selection.at("all") == true;
      require(all || group == "default" || ac.apGroups.names.count(group));
      for (const auto &[id, ap] : ac.aps)
        if (ap.adopted && (all || ac.apGroups.group(id) == group)) selected.insert(id);
    }
    require(!selected.empty());
    const bool uci = input.contains("values");
    const auto &sections = input.at(uci ? "values" : "rows");
    require((uci ? sections.is_object() : sections.is_array()) && sections.size() <= 128);
    bool main = false;
    for (auto row : sections) {
      require(row.is_object() && !row.contains("key") && !row.contains("allow_mac") &&
              !row.contains("deny_mac"));
      const auto type = val(row, uci ? ".type" : "type");
      require(!type.empty() && !row.contains(uci ? "type" : ".type"));
      if (type == "ethernet_port") {
        const auto id = val(row, "ap");
        require(adopted(id));
        if (uci) {
          auto &values = ports[id]["values"];
          values[to_string(values.size())] = move(row);
        } else ports[id].push_back(move(row));
        continue;
      }
      if (type == "controller") {
        require(!main);
        main = true;
        disabled = !number(val(row, "enabled", "1"), 0, 1);
        rebind = row.value("binding_changed", false);
        global = row.value("policy_changed", false);
        // netifd owns the resolved device. A logical network is not a
        // Linux device name. A changed binding may restart the service.
        if (!val(row, "network").empty()) row["interface"] = ac.cfg.device;
      }
      if (type == "wlan") {
        require(row.at("ssid").is_string());
        auto mark = [&](set<Source> &marks) {
          marks.emplace(val(row,"profile"), val(row,"slot"));
          if (!val(row,"slot_5g").empty())
            marks.emplace(val(row,"profile"), val(row,"slot_5g"));
        };
        if (row.value("policy_changed", false)) mark(policies);
        if (row.at("credential_changed") == true) mark(credentials);
      }
      rows.push_back(move(row));
    }
    require(main);
  }
};

// Include reserved and scheduled-off slots. Keep the source profile when a
// collision moves a WLAN to a different slot. No admission lists or keys.
J wlanValue(const Config &cfg, const SlotSources &slots, const Nets &active, const string &key) {
  if (!slots.count(key)) return nullptr;
  const auto &source = slots.at(key);
  const auto &row = cfg.groups.at(source.first).at(source.second);
  J out = {{"profile", source.first}, {"active", active.count(key) != 0}};
  for (auto field : {"ssid", "vlan", "enabled", "hidden", "max_sta", "isolate",
                     "security", "auth", "cipher", "rekey"})
    out[field] = row.at(field);
  const auto rule = cfg.rules.find(source);
  if (rule != cfg.rules.end() && rule->second.window.days) {
    const auto &w = rule->second.window;
    out["window"] = {w.days, w.start, w.stop};
  }
  return out;
}

struct Comparison {
  J items = J::array(), warnings = J::array();
  string block, skip;
  bool affected = false, ready = false;

  void add(J item, bool changed, const string &reason = "", bool denied = false) {
    affected |= changed || denied;
    if (denied && block.empty()) block = reason;
    if (!reason.empty()) item["reason"] = reason;
    item["state"] = denied ? "blocked" : !reason.empty() ? "skipped" :
                    changed ? "ready" : "unchanged";
    ready |= item.at("state") == "ready";
    items.push_back(move(item));
  }

  void ethernet(const AP &ap, const string &id, const Controller &ac, const Draft &draft, long now) {
    const auto p = draft.ports.find(id);
    const bool edit = p != draft.ports.end();
    const auto plan = ap.portPreview(id, ac.instance, now, ac.cfg.discoveryOnly,
                                    edit ? p->second.dump() : "[]");
    if (plan.at("state") == "preview") {
      for (const auto &jack : plan.at("ports")) {
        const bool changed = jack.at("current") != jack.at("after");
        add({{"kind", "port"}, {"jack", jack.at("jack")}, {"current", jack.at("current")},
             {"after", jack.at("after")}}, changed, changed ? "preview_only" : "", changed);
      }
      return;
    }
    const auto inventory = ap.portInventory(now, ac.cfg.discoveryOnly);
    const bool conflict = inventory.at("conflict") == true || inventory.at("profile_conflict") == true;
    if (!edit && !conflict && inventory.at("join") == 0) return;
    // A count, even from Join, supplies no trusted per-jack ordering.
    J item = {{"kind", "port"}, {"current", nullptr}, {"after", nullptr}};
    if (!conflict && inventory.at("join").is_number_integer()) item["count"] = inventory.at("join");
    add(move(item), edit, edit ? "preview_only" : conflict ? "port_conflict" : "no_map", edit);
  }
};
} // namespace batch

inline J Controller::batchReview(const J &input, time_t wall) const {
  const batch::Draft draft(*this, input);
  const Config next(draft.rows, &cfg);
  const auto minute = Window::current(wall);
  const auto now = nowSec();
  const bool restart = draft.rebind || cfg.device != next.device || cfg.ipv6 != next.ipv6;
  const bool global = draft.disabled || restart || draft.global ||
      cfg.discoveryOnly != next.discoveryOnly || cfg.rebootDay != next.rebootDay ||
      cfg.rebootSecond != next.rebootSecond || cfg.monitor != next.monitor ||
      cfg.warn[0] != next.warn[0] || cfg.warn[1] != next.warn[1] ||
      cfg.grace != next.grace || cfg.retention != next.retention || cfg.persistHistory != next.persistHistory;
  J targets = J::array(), plans = J::array(), unaffected = J::array();
  map<string, size_t> seen;
  size_t count = 0, bytes = 0;
  bool blocked = false;
  for (const auto &[id, a] : aps) {
    if (!a.adopted) continue;
    require(++count <= 512);
    const bool selected = draft.selected.count(id);
    batch::Comparison plan;
    SlotSources oldSlots, newSlots;
    ReloadTarget t;
    try {
      t = resolveReload(id, a, next, minute, &oldSlots, &newSlots);
    } catch (const runtime_error &) {
      // A profile collision can exhaust a band. Never display a partial
      // merge as a deletion or as a known proposed assignment.
      plan.block = "slot_limit";
    }
    const bool unresolved = !plan.block.empty();
    if (!unresolved) {
      try {
        validateDriver(a.driver, val(a.info, "model"), next.merge(t.names, id));
      } catch (const runtime_error &) {
        plan.block = "driver";
      }
      if (a.driver != "probe")
        plan.warnings = capabilityWarnings(a, t.after, a.driver == "legacy", &next);
      if (a.driver == "modern" && !draft.disabled && (t.before != t.after || t.radioChange || t.retry)
          && batch::noTemplateHandler(a.info, capabilities(a)))
        plan.block = "template";
    }
    if (draft.disabled) plan.skip = "disabled";
    else if (restart) plan.skip = "restart";
    else if (t.skip != "unchanged") plan.skip = t.skip;
    const bool work = !unresolved && plan.skip.empty() && t.skip.empty();
    if (work && plan.block.empty()) {
      if (!a.currentSession(now)) plan.block = "stale";
      else if (!a.session->q.empty()) plan.block = "busy";
      else if (a.driver == "modern" && !widthReady(a, next)) plan.block = "width_unverified";
      else for (const auto &warning : plan.warnings) {
        const string code = val(warning, "code");
        if (val(warning, "source") == "join" && (code == "band_not_reported" ||
            code == "ambiguous_band" || code == "mode_unavailable" || code == "wpa3_unavailable" ||
            code == "ssid_limit")) {
          plan.block = "capability";
          break;
        }
      }
      // A radio-only edit needs a matching band too. The regular WLAN
      // warnings only check for a missing band with assigned networks.
      if (t.radioChange && !a.session->joinReport.is_null()) {
        const auto &radios = a.session->joinReport.at("radios");
        for (int r : {1, 2})
          if (cfg.settings(id,r) != next.settings(id,r) && none_of(radios.begin(),radios.end(),
              [r](const J &radio){ return radio.at("band_ghz") == (r == 1 ? "2.4" : "5"); })) {
            plan.warnings.push_back({{"code","band_not_reported"},{"band_ghz",r == 1 ? "2.4" : "5"},
                                     {"source","join"}});
            if (plan.block.empty()) plan.block = "capability";
          }
      }
    }
    auto item = [&](J value, bool changed, string skip = "") {
      if (!plan.block.empty() && (changed || unresolved))
        plan.add(move(value), changed, plan.block, true);
      else
        plan.add(move(value), changed, !skip.empty() ? skip : changed ? plan.skip : "");
    };
    if (global)
      item({{"kind","controller"}, {"current",{{"enabled",true},{"passive",cfg.discoveryOnly}}},
            {"after",{{"enabled",!draft.disabled},{"passive",next.discoveryOnly}}},
            {"policy_changed",draft.global}}, true);
    if (unresolved) {
      item({{"kind","wlan"}, {"current",nullptr}, {"after",nullptr}}, true);
    } else {
      if (a.profiles != t.names)
        item({{"kind","profiles"}, {"current",a.profiles}, {"after",t.names}}, true);
      set<string> keys;
      for (const auto &entry : oldSlots) keys.insert(entry.first);
      for (const auto &entry : newSlots) keys.insert(entry.first);
      // Include outstanding removals and the full retry of a partial queue.
      const auto prior = recoverySlots(a, t.before, t.after, a.driver == "legacy");
      if (work) for (const auto &entry : prior) keys.insert(entry.first);
      for (const auto &key : keys) {
        auto before = batch::wlanValue(cfg, oldSlots, t.before, key);
        auto after = batch::wlanValue(next, newSlots, t.after, key);
        const bool policy = newSlots.count(key) && draft.policies.count(newSlots.at(key));
        // A scheduled-off service still has a credential and a future
        // scope. Do not infer equality from two empty active maps.
        const bool credential = newSlots.count(key) && draft.credentials.count(newSlots.at(key));
        const bool remove = work && prior.count(key) &&
                            (!t.after.count(key) || t.after.at(key) != prior.at(key));
        const bool set = work && t.after.count(key) && (!a.session->configured ||
                         !prior.count(key) || t.after.at(key) != prior.at(key));
        const bool changed = before != after || credential || policy || remove || set;
        J row = {{"kind","wlan"}, {"slot",key}, {"current",move(before)}, {"after",move(after)}};
        if (credential) row["credential_changed"] = true;
        if (policy) row["policy_changed"] = true;
        if (remove) row["remove"] = true;
        if (set) row["set"] = true;
        item(move(row), changed, changed && !remove && !set && !t.before.count(key) &&
             !t.after.count(key) && plan.skip.empty() ? "inactive" : "");
      }
    }
    for (int r : {1, 2}) {
      auto before = cfg.previewRadio(id,r), after = next.previewRadio(id,r);
      bool changed = before != after;
      if (a.driver != "modern" && !changed) continue;
      item({{"kind","radio"}, {"radio",r}, {"current",move(before)}, {"after",move(after)}},
           changed, a.driver == "legacy" ? "legacy_radio" : "");
    }
    if (work && t.retry)
      item({{"kind","recovery"}, {"current","failed"}, {"after","reapply"}}, true);
    plan.ethernet(a, id, *this, draft, now);
    if (!selected && !plan.affected && plan.block.empty()) {
      unaffected.push_back(id);
      continue;
    }
    blocked |= !plan.block.empty();
    // Share identical comparisons across the fleet. Bound distinct plans
    // and the final response. Never silently truncate the recipient list.
    const string state = !plan.block.empty() ? "blocked" : plan.ready ? "ready" :
                         plan.affected ? "skipped" : "unchanged";
    J detail = {{"state",state}, {"items",move(plan.items)}, {"warnings",move(plan.warnings)}};
    if (!plan.block.empty()) detail["reason"] = plan.block;
    else if (state == "skipped" && !plan.skip.empty()) detail["reason"] = plan.skip;
    auto entry = seen.emplace(detail.dump(), plans.size());
    if (entry.second) {
      bytes += entry.first->first.size();
      require(bytes <= 384 * 1024);
      plans.push_back(move(detail));
    }
    targets.push_back({{"identity",id}, {"session",a.epoch}, {"group",apGroups.group(id)},
                       {"selected",selected}, {"plan",entry.first->second}});
  }
  return {{"instance",instance}, {"revision",reloadRevision}, {"inventory",count},
          {"targets",move(targets)}, {"unaffected",move(unaffected)}, {"plans",move(plans)},
          {"blocked",blocked}, {"delivery","none"}};
}

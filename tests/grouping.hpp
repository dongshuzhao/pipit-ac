// SPDX-License-Identifier: GPL-3.0-only
// Local AP groups must leave the active controller and its queues alone.
void apGrouping(const string &path) {
  const string other = "02:00:00:00:00:02", pending = "02:00:00:00:00:03";
  auto extra = network(added, "Other");
  extra["profile"] = "office";
  extra["aps"] = J::array({id});
  Config cfg(J::array({J{{"type","controller"},{"interface","lo"}}, network(first,"Base"), extra,
                       J{{"type","radio"},{"radio",1},{"ap",id},{"channel",11}}}));
  const string loopback = hexbin("7f000001");
  Controller ac(cfg, path, loopback);
  for (const auto &key : {id, other, pending}) {
    auto &a = ac.aps[key];
    a.info = {{"identity",key}};
    if (key == pending) continue;
    a.driver = "modern";
    a.adopted = true;
    a.epoch = ++ac.generation;
    if (key == id) a.profiles.push_back("office");
    a.managed.slots.insert(first);
    auto &s = connectAP(ac,key);
    s.remote.ss_family = AF_INET;
    s.last = nowSec();
    s.started = s.configured = true;
  }
  ac.save();
  const auto read = [&]() { return J::parse(ifstream(path)); };
  const auto old = read();
  require(!old.contains("ap_groups") && ac.apGroups.group(id) == "default", "implicit group");
  auto &busy = *ac.aps.at(id).session;
  auto &idle = *ac.aps.at(other).session;
  busy.start({ac.ledMsg("on")}, "led");
  const auto queued = busy.q;
  const auto settings = ac.cfg.settings(id,1);
  const auto preview = ac.call({{"method","preview"},{"identity",id}});
  auto action = [&](string op, string target, string value) {
    auto r = ac.call({{"method",op},{"identity",target},{"value",value}});
    require(r.at("ok") == true && r.at("delivery") == "none", "group result");
    require(ac.aps.at(id).session.get() == &busy && ac.aps.at(other).session.get() == &idle &&
            busy.q == queued && idle.q.empty() && busy.operation == "led" &&
            busy.configured && idle.configured, "group changed session or queued work");
    require(ac.cfg.settings(id,1) == settings &&
            ac.call({{"method","preview"},{"identity",id}}) == preview, "group changed AP overrides");
    auto saved = read();
    saved.erase("ap_groups");
    for (auto &d : saved["devices"]) d.erase("ap_group");
    require(saved == old, "group changed saved AP settings");
    return r.at("group").get<string>();
  };
  auto reject = [&](string op, string target, string value) {
    const auto before = read();
    try {
      ac.call({{"method",op},{"identity",target},{"value",value}});
    } catch (const runtime_error &) {
      require(read() == before, "rejected edit persisted");
      return;
    }
    throw runtime_error("unexpected AP group edit");
  };
  for (auto name : {"", " ", "\u3000", "DEFAULT", "默认", "預設", "a\nb",
                    "\u2002Default\u00a0", "\u2002\u3000", "a\u2028b"})
    reject("group_create","",name);
  reject("group_create","",string(51,'x'));
  const auto a = action("group_create","","Office"), b = action("group_create",""," \u3000二楼 ");
  require(ac.apGroups.names.at(b) == "二楼", "group label whitespace");
  string longName;
  for (int i = 0; i < 50; ++i) longName += "层";
  action("group_rename",b,longName);
  reject("group_rename",b,longName+"层");
  action("group_rename",b,"二楼");
  reject("group_create","","office");
  reject("group_rename",a,"二楼");
  reject("group_delete","default","Default");
  reject("group_rename","default","Custom");
  reject("group_move",pending,a);
  reject("group_move","missing",a);
  reject("group_move",id,"missing");
  for (auto key : {id,other}) action("group_move",key,a);
  action("group_rename",a,"First floor");
  reject("group_delete",a,"Office");
  action("group_move",other,b);
  action("group_move",other,"default");
  require(!read().at("devices").at(other).contains("ap_group"), "explicit default saved");
  action("group_move",other,a);
  {
    Controller reloaded(cfg,path,loopback);
    require(reloaded.apGroups.list() == ac.apGroups.list() &&
            reloaded.apGroups.group(id) == a && reloaded.apGroups.group(other) == a &&
            !reloaded.aps.count(pending), "group restart");
  }
  fs::create_directory(path + ".new");
  action("group_move",other,a); // Unchanged choices need no checkpoint.
  action("group_rename",a,"First floor");
  reject("group_create","","Unsaved");
  reject("group_move",other,b);
  reject("group_rename",a,"Unsaved");
  reject("group_delete",a,"First floor");
  require(ac.apGroups.names.size() == 2 && ac.apGroups.names.at(a) == "First floor" &&
          ac.apGroups.group(id) == a && ac.apGroups.group(other) == a, "group save rollback");
  fs::remove(path + ".new");
  action("group_delete",a,"First floor");
  require(ac.apGroups.members.empty(), "deleted group retained members");
  action("group_delete",b,"二楼");
  Controller last(cfg,path,loopback);
  require(last.apGroups.names.empty() && last.apGroups.members.empty(), "last group restart");
  auto created = last.call({{"method","group_create"},{"value","First floor"}});
  require(created.at("group") != a && created.at("group") != b, "stale group id reused");
  last.call({{"method","group_move"},{"identity",id},{"value",created.at("group")}});
  last.call({{"method","forget"},{"identity",id},{"value",id}});
  require(last.apGroups.group(id) == "default" && !read().at("devices").contains(id), "forget group");
  for (unsigned i = 1; i < APGroups::limit; ++i) last.apGroups.create(to_string(i));
  bool blocked = false;
  try { last.call({{"method","group_create"},{"value","Full"}}); }
  catch (const runtime_error &) { blocked = true; }
  require(blocked && last.apGroups.names.size() == APGroups::limit, "unbounded AP groups");
  cout << "Local AP groups, persistence and command isolation passed" << endl;
}

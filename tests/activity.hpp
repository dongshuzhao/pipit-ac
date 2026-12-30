// SPDX-License-Identifier: GPL-3.0-only
// E49. Drive UTC and steady seconds together without changing the host clock.
void activityFixture(const string &path) {
  using A = APActivity;
  constexpr time_t start = 1735689600; // Midnight UTC
  constexpr long base = 1000;
  constexpr int span = 336 * 3600;
  A ring;
  for (int i = 0; i <= span; ++i)
    ring.observe(start+i, base+i, i < 3600 ? A::Connected : A::Offline);
  auto window = ring.report(start+span,base+span,A::Offline);
  auto &hours = window.at("hours");
  require(hours.size()==336 && window.at("start")==start && hours[0]=="connected" &&
          all_of(hours.begin()+1,hours.end(),[](const J &v){ return v=="offline"; }),
          "14-day window or exact hour boundary");
  for (int i = 1; i <= 3600; ++i)
    ring.observe(start+span+i,base+span+i,A::Offline);
  window = ring.report(start+span+3600,base+span+3600,A::Offline);
  require(window.at("start")==start+3600 && window.at("hours")[0]=="offline",
          "first hour did not expire");
  auto unknown = [](const J &r) {
    auto &h = r.at("hours");
    return h.size()==336 && all_of(h.begin(),h.end(),[](const J &v){ return v=="unknown"; });
  };
  require(unknown(ring.report(start+2*span+3600,base+2*span+3600,A::Connected)) &&
          unknown(ring.report(start+span,base+span+3601,A::Connected)),
          "old data resurfaced after a long gap or clock rollback");
  A gap;
  gap.observe(start,base,A::Offline);
  require(gap.report(start+2,base+2,A::Offline).at("current")=="unknown",
          "skipped tick counted as continuous coverage");
  gap = {};
  for (int i = 1; i <= 7199; ++i) gap.observe(start+i,base+i,A::Connected);
  auto boundary = gap.report(start+7200,base+7200,A::Connected);
  require(boundary.at("hours")[334]=="unknown" && boundary.at("hours")[335]=="connected",
          "mid-hour start or projected boundary");
  gap = {};
  gap.observe(start,base,A::Connected);
  for (long i = 1; i <= 3; ++i)
    (void)gap.report(start+i,base+i,A::Connected);
  gap.observe(start+4,base+4,A::Connected);
  require(gap.report(start+4,base+4,A::Connected).at("current")=="unknown",
          "read requests repaired a gap");
  gap.observe(start+3600,base+3600,A::Offline);
  gap.observe(start+3601,base+3601,A::Unknown);
  require(gap.report(start+3602,base+3602,A::Offline).at("current")=="unknown" &&
          unknown(gap.report(start+3602,base+3602,A::Offline)),
          "partial tracking filled an hour");
  gap.observe(start+7200,base+7200,A::Offline);
  require(gap.report(start+7201,base+7210,A::Offline).at("current")=="unknown",
          "steady clock discontinuity");

  const string peer = "02:00:00:00:00:02";
  Config cfg(J::array({J{{"type","controller"},{"interface","lo"}}}));
  Controller ac(cfg,path,hexbin("7f000001"));
  for (const auto &key : {id,peer}) {
    auto &a = ac.aps[key];
    a.adopted = true;
    a.info = {{"identity",key}};
  }
  ac.save();
  const J saved = J::parse(ifstream(path));
  const J request = {{"method","activity"},{"identity",id}};
  auto &a = ac.aps.at(id);
  auto connect = [&](int t) {
    a.epoch = ++ac.generation;
    auto &s = connectAP(ac,id);
    s.remote.ss_family = AF_INET;
    s.last = base+t;
    require(a.management(base+t,false)==A::Offline,"DTLS alone counted as Run");
    ac.control(id,msg(9,1),start+t,base+t);
    require(s.started && s.q.empty(),"Probe fixture did not reach Run");
  };
  connect(0);
  for (int i = 0; i <= 7200; ++i) {
    if (i%60==0) a.session->last = base+i;
    if (i==3900) {
      // A close and a new Run both between observations, in the same second.
      a.closeSession("replaced",start+i,base+i);
      connect(i);
    }
    ac.tick(start+i,base+i);
  }
  auto read = [&](int t) { return ac.call(request,start+t,base+t); };
  auto before = read(7200);
  require(before.at("instance")==ac.instance && before.at("identity")==id &&
          before.at("hours")[333]=="unknown" && before.at("hours")[334]=="connected" &&
          before.at("hours")[335]=="interrupted" && before.at("current")=="connected" &&
          before.at("now")=="connected" && before.at("as_of")==start+7200,
          "management transitions were missed");
  auto other = ac.call({{"method","activity"},{"identity",peer}},start+7200,base+7200);
  require(other.at("hours")[334]=="offline" && other.at("hours")[335]=="offline" &&
          other.at("current")=="offline","APs shared history");
  require(before.dump().size()<8192 && ac.status().dump().find("\"hours\"")==string::npos,
          "activity inflated status or response");
  auto rejects = [&](const J &q, time_t wall=1735689600) {
    try { ac.call(q,wall,base); }
    catch (const runtime_error &) { return true; }
    return false;
  };
  require(rejects({{"method","activity"}}) &&
          rejects({{"method","activity"},{"identity",id},{"value","unexpected"}}) &&
          rejects({{"method","activity"},{"identity","unknown"}}) &&
          rejects(request,0),"bad activity request or unset clock accepted");
  // Overwrite two records out of wall-clock order. The later timestamp
  // remains the conservative cutoff for empty interval claims.
  EventJournal journal;
  for (int i = 0; i < 1024; ++i)
    journal.add(EventJournal::Closed,peer).at = start+(i ? 10 : 200);
  auto page = [&] { return journal.page({{"limit",1}},ac.instance); };
  require(page().at("evicted_through")==0,"false journal loss");
  for (int i = 0; i < 2; ++i) journal.add(EventJournal::Closed,id).at = start+300;
  require(page().at("evicted_through")==start+200 && page().at("evicted")==2 &&
          !journal.summary().contains("evicted_through"),"journal lost its eviction cutoff");
  for (int i = 0; i <= 1024; ++i) ac.journal.add(EventJournal::Closed,peer);
  require(read(7200)==before && a.session->q.empty() && J::parse(ifstream(path))==saved,
          "journal rollover affected activity or read changed AP state");
  for (int i = 7201; i <= 7321; ++i) ac.tick(start+i,base+i);
  require(!a.session && read(7321).at("current")=="interrupted" &&
          read(7321).at("now")=="offline","session timeout");
  Controller restarted(cfg,path,hexbin("7f000001"));
  restarted.tick(start+7322,base+7322);
  auto blank = restarted.call(request,start+7322,base+7322);
  require(unknown(blank) && blank.at("current")=="unknown" && blank.at("now")=="offline" &&
          blank.at("instance")!=before.at("instance"),"history survived restart");
  auto passive = cfg;
  passive.discoveryOnly = true;
  ac.reload(passive,start+7322,base+7322);
  require(read(7322).at("now")=="unknown","passive observation labeled offline");
  ac.reload(cfg,start+7322,base+7322);
  require(read(7322).at("current")=="unknown" && read(7322).at("hours")==before.at("hours"),
          "brief passive interval was missed or erased earlier coverage");
  ac.call({{"method","forget"},{"identity",id},{"value",id}},start+7322,base+7322);
  require(rejects(request),"forgotten AP activity still visible");
  ac.call({{"method","adopt"},{"identity",id},{"value","probe"}},start+7323,base+7323);
  require(unknown(read(7323)),"new adoption inherited history");
  cout << "AP activity passed, " << sizeof(A) << " bytes per AP, "
       << sizeof(A)*512 << " bytes for 512 APs + " << sizeof(int64_t)
       << " bytes for journal cutoff" << endl;
}

// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "ethernet.hpp"
#include "dtls.hpp"
#include "neighbors.hpp"
#include <chrono>
#include <filesystem>
#include <optional>
#include <openssl/pem.h>
#include <openssl/rsa.h>
#include <unistd.h>
namespace fs = std::filesystem;
socklen_t endpointSize(const sockaddr_storage &s) {
  return s.ss_family == AF_INET6 ? sizeof(sockaddr_in6) : sizeof(sockaddr_in);
}
string endpointIP(const sockaddr_storage &s) {
  char address[INET6_ADDRSTRLEN];
  const void *ip = s.ss_family == AF_INET6
    ? static_cast<const void *>(&reinterpret_cast<const sockaddr_in6 &>(s).sin6_addr)
    : static_cast<const void *>(&reinterpret_cast<const sockaddr_in &>(s).sin_addr);
  require(inet_ntop(s.ss_family, ip, address, sizeof address));
  return address;
}
bool sameHost(const sockaddr_storage &a, const sockaddr_storage &b) {
  if (a.ss_family != b.ss_family) return false;
  if (a.ss_family == AF_INET)
    return reinterpret_cast<const sockaddr_in &>(a).sin_addr.s_addr ==
           reinterpret_cast<const sockaddr_in &>(b).sin_addr.s_addr;
  if (a.ss_family != AF_INET6) return false;
  const auto &x = reinterpret_cast<const sockaddr_in6 &>(a);
  const auto &y = reinterpret_cast<const sockaddr_in6 &>(b);
  return x.sin6_scope_id == y.sin6_scope_id &&
         IN6_ARE_ADDR_EQUAL(&x.sin6_addr, &y.sin6_addr);
}
bool sameEndpoint(const sockaddr_storage &a, const sockaddr_storage &b) {
  if (!sameHost(a, b)) return false;
  if (a.ss_family == AF_INET)
    return reinterpret_cast<const sockaddr_in &>(a).sin_port ==
           reinterpret_cast<const sockaddr_in &>(b).sin_port;
  return reinterpret_cast<const sockaddr_in6 &>(a).sin6_port ==
         reinterpret_cast<const sockaddr_in6 &>(b).sin6_port;
}
long nowSec() {
  return chrono::duration_cast<chrono::seconds>(
             chrono::steady_clock::now().time_since_epoch())
      .count();
}
void saveFile(string path, string data) {
  string tmp = path + ".new";
  ofstream f(tmp, ios::binary);
  require(f.is_open(), "Cannot persist " + path);
  f << data;
  f.close();
  if (!f.good() || rename(tmp.c_str(), path.c_str()) != 0) {
    // A partial checkpoint must not consume the space needed for a retry.
    unlink(tmp.c_str());
    throw runtime_error("Cannot persist " + path);
  }
}
using Context = unique_ptr<SSL_CTX, decltype(&SSL_CTX_free)>;
Context serverContext(string dir, bool ephemeral = false,
                     string dtlsVersion = "1.0") {
  string key = dir + "/pipit-ac.key", cert = dir + "/pipit-ac.crt";
  Context ctx(SSL_CTX_new(DTLS_server_method()), SSL_CTX_free);
  require(bool(ctx), "DTLS unavailable");
  configureDtlsContext(ctx.get(), dtlsVersion);
  if (ephemeral || (!fs::exists(key) && !fs::exists(cert))) {
    unique_ptr<EVP_PKEY, decltype(&EVP_PKEY_free)> p(EVP_RSA_gen(2048),
                                                     EVP_PKEY_free);
    unique_ptr<X509, decltype(&X509_free)> x(X509_new(), X509_free);
    require(p && x, "Certificate allocation failed");
    X509_set_version(x.get(), 2);
    ASN1_INTEGER_set(X509_get_serialNumber(x.get()), time(nullptr));
    X509_gmtime_adj(X509_getm_notBefore(x.get()), -300);
    X509_gmtime_adj(X509_getm_notAfter(x.get()), 315360000L);
    X509_set_pubkey(x.get(), p.get());
    auto name = X509_get_subject_name(x.get());
    for (auto &[k, v] : vector<pair<string, string>>{
             {"O", "Default Company Ltd"}, {"L", "Default City"}, {"C", "XX"}})
      X509_NAME_add_entry_by_txt(name, k.c_str(), MBSTRING_ASC,
                                 (unsigned char *)v.data(), -1, -1, 0);
    X509_set_issuer_name(x.get(), name);
    require(X509_sign(x.get(), p.get(), EVP_sha256()) > 0,
            "Certificate signing failed");
    if (ephemeral) {
      require(SSL_CTX_use_certificate(ctx.get(), x.get()) &&
              SSL_CTX_use_PrivateKey(ctx.get(), p.get()), "DTLS self-test identity failed");
    } else {
      unique_ptr<BIO, decltype(&BIO_free)> b(BIO_new(BIO_s_mem()), BIO_free);
      require(b && PEM_write_bio_PrivateKey(b.get(), p.get(), nullptr, nullptr, 0,
                                            nullptr, nullptr),
              "Key generation failed");
      char *data = nullptr;
      auto len = BIO_get_mem_data(b.get(), &data);
      saveFile(key, string(data, len));
      (void)BIO_reset(b.get());
      require(PEM_write_bio_X509(b.get(), x.get()),
              "Certificate encoding failed");
      len = BIO_get_mem_data(b.get(), &data);
      saveFile(cert, string(data, len));
    }
  }
  if (!ephemeral)
    require(SSL_CTX_use_certificate_file(ctx.get(), cert.c_str(), SSL_FILETYPE_PEM) &&
                SSL_CTX_use_PrivateKey_file(ctx.get(), key.c_str(), SSL_FILETYPE_PEM) &&
                SSL_CTX_check_private_key(ctx.get()),
            "Invalid certificate or key");
  SSL_CTX_set_cookie_generate_cb(ctx.get(),
                                 [](SSL *s, unsigned char *out, unsigned *len) {
                                   memcpy(out, SSL_get_app_data(s), 16);
                                   *len = 16;
                                   return 1;
                                 });
  SSL_CTX_set_cookie_verify_cb(
      ctx.get(), [](SSL *s, const unsigned char *in, unsigned len) -> int {
        return len == 16 && CRYPTO_memcmp(in, SSL_get_app_data(s), 16) == 0;
      });
  return ctx;
}
// Only the last accepted reload. Keep the step order (including a delete
// followed by a set), never the frames, keys or a reference to a session.
struct ReloadProgress {
  struct Step {
    const char *op;
    string slot;
    string state = "queued";
  };
  vector<Step> steps;
  string reason;
  bool previous = false;
  bool channel[2]{};

  explicit ReloadProgress(const Queue &q) {
    for (const auto &frame : q) {
      if (u(frame, 11) == 1)
        steps.push_back({num(frame, 16) == 1027 ? "delete" : "set",
                         slot(u(frame, 20), u(frame, 21))});
      else
        steps.push_back({num(frame, 16) != 37 ? "country" :
                         num(frame, 26) == 118 ? "wireless" : "led", {}});
    }
  }
  void finished(size_t index, bool failed) {
    steps.at(index).state = failed ? "failed" : "acknowledged";
    if (failed)
      for (size_t i = index + 1; i < steps.size(); ++i)
        steps[i].state = "skipped";
  }
  J report(bool current) const {
    J list = J::array();
    for (const auto &s : steps) {
      string state = s.state;
      if (!current && state == "queued") state = "unknown";
      J entry = {{"op", s.op}, {"state", state}};
      if (!s.slot.empty()) entry["slot"] = s.slot;
      list.push_back(move(entry));
    }
    return {{"current", current}, {"steps", move(list)}, {"reason", reason}, {"previous", previous}};
  }
};

// The AP may continue reporting after a new Join without a request.
// Only Request may add the stock switches to a configuration response.
enum class PanelReports { None, SingleWlan, Request };

struct Session {
  Handshake handshake;
  unique_ptr<SSL, decltype(&SSL_free)> ssl;
  unsigned char cookie[16];
  sockaddr_storage remote;
  int fd;
  long last = nowSec(), sent = 0;
  int retries = 0, fragment = 0;
  bool started = false;
  Queue q;
  string result = "waiting", provisionResult = "waiting";
  unsigned declined = 0, completedSteps = 0;
  weak_ptr<ReloadProgress> reload;
  unsigned sendErrors = 0;
  J provisionFailure;
  J joinReport, statistics;
  ReportedModel joinModel;
  PanelReports panelReports = PanelReports::None;
  // Require an actual station join after this session's configuration response.
  std::optional<uint64_t> reportsAfter;
  void clearPanelReports() {
    panelReports = PanelReports::None;
    reportsAfter.reset();
  }
  // A descriptor change also retires the previous Join's profile comparison.
  std::optional<PortReport> joinPorts;
  // Reserved for independent, verified observations only. No current
  // firmware decoder or configuration input can populate this baseline.
  unique_ptr<const ethernet::Baseline> portBaseline;
  RoamingJoin roamingJoin;
  NeighborReports neighbors;
  long statisticsAt = 0;
  // A session-local window of association attempts, never a DHCP binding.
  deque<pair<long, J>> multiLinkRequests;
  void pruneRequests(long now) {
    while (!multiLinkRequests.empty() && now - multiLinkRequests.front().first >= 120)
      multiLinkRequests.pop_front();
  }
  void observeRequest(const J &request) {
    long now = nowSec();
    pruneRequests(now);
    auto &requests = multiLinkRequests;
    auto old = find_if(requests.begin(), requests.end(), [&](const auto &item) {
      return item.second.at("mld") == request.at("mld");
    });
    if (old != requests.end())
      requests.erase(old);
    if (requests.size() >= 64)
      requests.pop_front();
    requests.emplace_back(now, request);
  }
  J observedRadios = J::array();
  J slots = J::object();
  Session(SSL_CTX *c, int fd, sockaddr_storage addr)
      : ssl(SSL_new(c), SSL_free), remote(addr), fd(fd) {
    require(ssl && RAND_bytes(cookie, 16) == 1, "DTLS setup failed");
    handshake.attach(ssl.get());
    SSL_set_app_data(ssl.get(), cookie);
    SSL_set_options(ssl.get(), SSL_OP_COOKIE_EXCHANGE | SSL_OP_NO_QUERY_MTU);
    SSL_set_mtu(ssl.get(), 1440);
    SSL_set_bio(ssl.get(), BIO_new(BIO_s_mem()), BIO_new(BIO_s_mem()));
    SSL_set_accept_state(ssl.get());
  }
  bool ready() const { return SSL_is_init_finished(ssl.get()); }
  void flush() {
    auto bio = SSL_get_wbio(ssl.get());
    char *ptr;
    long size = BIO_get_mem_data(bio, &ptr);
    if (size <= 0)
      return;
    string data(ptr, size);
    (void)BIO_reset(bio);
    for (size_t p = 0; p < data.size();) {
      size_t n = 13 + num(data, p + 11);
      require(p + n <= data.size());
      string packet = word(0x01000000) + data.substr(p, n);
      if (sendto(fd, packet.data(), packet.size(), 0, (sockaddr *)&remote,
                 endpointSize(remote)) < 0) {
        ++sendErrors;
        if (!ready()) {
          handshake.finish("transport");
          throw runtime_error("DTLS datagram send failed");
        }
      }
      p += n;
    }
  }
  vector<string> receive(string packet) {
    auto s = ssl.get();
    require(BIO_write(SSL_get_rbio(s), packet.data(), packet.size()) ==
            (int)packet.size());
    vector<string> messages;
    for (;;) {
      char buffer[16384];
      ERR_clear_error();
      int n = SSL_read(s, buffer, sizeof buffer);
      int err = SSL_get_error(s, n);
      if (ready())
        handshake.finish();
      else if (n <= 0 && err != SSL_ERROR_WANT_READ && err != SSL_ERROR_WANT_WRITE)
        handshake.finish(handshake.reason(ERR_peek_last_error()));
      flush();
      if (n > 0) {
        last = nowSec();
        messages.emplace_back(buffer, n);
        continue;
      }
      if (err == SSL_ERROR_WANT_READ || err == SSL_ERROR_WANT_WRITE)
        break;
      if (handshake.failure)
        throw runtime_error(string("DTLS handshake failed: ") + handshake.failure);
      throw runtime_error("DTLS session closed");
    }
    return messages;
  }
  void sendControl(string m) {
    auto writeOne = [&](string data) {
      require(SSL_write(ssl.get(), data.data(), data.size()) ==
                  (int)data.size(),
              "DTLS send failed");
      flush();
    };
    if (m.size() <= 1288)
      return writeOne(m);
    fragment++;
    for (size_t p = 8; p < m.size(); p += 1280) {
      auto h = m.substr(0, 3) + byte1(p + 1280 >= m.size() ? 192 : 128) +
               be(fragment) + be(p - 8);
      writeOne(h + m.substr(p, 1280));
    }
  }
  // One bounded, out-of-order control message per AP. Offsets in the
  // CAPWAP fragment field are already shifted by three bits on the wire.
  struct Assembly {
    int id = -1;
    long until = 0;
    string header, bytes, present;
    size_t total = 0, count = 0;
  } assembly;
  string assemble(const string &packet) {
    if (packet.size() < 8)
      return {};
    if (!(u(packet, 3) & 128))
      return packet;
    auto &a = assembly;
    int id = num(packet, 4);
    bool final = u(packet, 3) & 64;
    size_t offset = num(packet, 6), n = packet.size() - 8;
    if (offset % 8 || !n || (!final && n % 8) || offset + n > 16384 ||
        (u(packet, 1) >> 3) != 2) {
      a = {};
      return {};
    }
    // Only the fragment and last-fragment bits may vary across pieces.
    const auto header = packet.substr(0, 3) + byte1(u(packet, 3) & 63);
    if (id != a.id || nowSec() >= a.until) {
      a = {};
      a.id = id;
      a.until = nowSec() + 5;
      a.header = header;
    }
    // Until the first final fragment, every stored piece promises
    // further bytes. Its end must be strictly before the final length.
    const size_t end = offset + n;
    if (a.header != header ||
        (a.total && (final ? end != a.total : end >= a.total)) ||
        (!a.total && final && a.bytes.size() >= end)) {
      a = {};
      return {};
    }
    if (final)
      a.total = end;
    if (a.bytes.size() < end) {
      a.bytes.resize(end);
      a.present.resize(end);
    }
    for (size_t i = 0; i < n; ++i) {
      size_t j = i + offset;
      if (a.present[j] && a.bytes[j] != packet[i + 8]) {
        a = {};
        return {};
      }
      if (!a.present[j]) {
        a.present[j] = 1;
        ++a.count;
        a.bytes[j] = packet[i + 8];
      }
    }
    if (!a.total || a.count != a.total)
      return {};
    string m = a.header + word(0) + a.bytes;
    a = {};
    return m;
  }

  struct Cached {
    long until;
    string request, response;
    // One entry per validated single-link decision in wire order.
    struct Admission { bool allowed, recorded; };
    vector<Admission> admissions;
    uint64_t generation;
    bool recheck = false;
  };
  int replyMinute = -2;
  deque<Cached> recent;
  map<int, unsigned> elements;
  int duplicates = 0, rejected = 0, nextSequence = 1;
  string phase = "dtls", operation;
  // Preserve all unsigned 32-bit AP results alongside local errors
  // (-1 for invalid or missing results, -2 for retry exhaustion).
  int64_t lastCode = 0;
  bool configured = false;
  // slots describes only the latest provision batch. Keep the SSID from a
  // successful set for unchanged slots across incremental batches, in this
  // session only. A reservation on disk cannot supply this evidence.
  map<string, string> confirmedWlans;
  void recheckAdmissions() {
    for (auto &c : recent)
      if (!c.admissions.empty()) c.recheck = true;
  }
  Cached *cached(const string &m) {
    for (auto &c : recent)
      if (c.until > nowSec() && c.request == m) return &c;
    return nullptr;
  }
  void remember(const string &request, const string &reply,
                vector<Cached::Admission> admissions, uint64_t generation) {
    if (recent.size() >= 8)
      recent.pop_front();
    recent.push_back({nowSec() + 10, request, reply, move(admissions), generation});
  }
  void transmit() {
    if (q.empty()) {
      result = "confirmed";
      if (operation == "provision") {
        configured = true;
        provisionResult = result;
      }
      return;
    }
    sent = nowSec();
    const auto errors = sendErrors;
    sendControl(q.front());
    if (operation == "provision")
      if (auto work = reload.lock()) {
        auto &state = work->steps.at(completedSteps).state;
        if (state != "sent") state = errors == sendErrors ? "sent" : "unknown";
      }
    if (u(q.front(), 11) == 17) {
      q.clear();
      configured = false;
      result = "sent";
    }
  }
  void start(Queue messages, string action = "provision") {
    require(q.empty(), "AP busy");
    operation = action;
    if (action == "provision") {
      reload.reset();
      // A report from the previous configuration cannot verify this one.
      completedSteps = 0;
      provisionFailure = nullptr;
      statistics = nullptr;
      neighbors = {};
      multiLinkRequests.clear();
      slots = J::object();
      if (!configured) confirmedWlans.clear();
      configured = false;
    }
    q = move(messages);
    for (auto &m : q) {
      m[12] = char(nextSequence);
      nextSequence = (nextSequence + 1) & 255;
    }
    lastCode = retries = 0;
    if (q.empty()) {
      result = "idle";
      if (action == "provision") {
        configured = true;
        provisionResult = "confirmed";
      }
      return;
    }
    result = "pending";
    sent = 0;
    if (action == "provision")
      provisionResult = result;
    else
      transmit();
  }
  void finishStep(int64_t code) {
    auto &a = q.front();
    lastCode = code;
    if (operation == "provision")
      if (auto work = reload.lock()) work->finished(completedSteps, code != 0);
    if (u(a, 11) == 1) {
      string s = slot(u(a, 20), u(a, 21));
      bool adding = num(a, 16) == 1024;
      slots[s] = {{"ssid", adding ? a.substr(39, num(a, 18) - 19) : ""},
                  {"op", adding ? "set" : "delete"},
                  {"state", code ? "failed" : "confirmed"},
                  {"code", code}};
      if (adding && !code)
        confirmedWlans[s] = slots.at(s).at("ssid").get<string>();
      else
        confirmedWlans.erase(s);
    }
    if (code) {
      if (operation == "provision") {
        bool wlan = u(a, 11) == 1;
        string step = wlan ? (num(a, 16) == 1024 ? "set" : "delete")
                           : num(a, 16) != 37 ? "country"
                           : num(a, 26) == 118 ? "wireless" : "led";
        provisionFailure = {{"step", step}, {"code", code},
                            {"completed", completedSteps}, {"skipped", q.size() - 1}};
        if (wlan)
          provisionFailure["slot"] = slot(u(a, 20), u(a, 21));
      }
      q.clear();
      result = code == -2 ? "timed_out" : "failed";
      if (operation == "provision")
        provisionResult = result;
      return;
    }
    if (operation == "provision")
      ++completedSteps;
    q.pop_front();
    retries = 0;
    transmit();
  }
  template<class Remove> void ack(const string &m, Remove removeSlot) {
    if (q.empty() || !sent || q.front()[12] != m[12])
      return;
    bool wlan = u(q.front(), 11) == 1;
    // Match all four bytes of the CAPWAP control message type. A different
    // enterprise prefix must never confirm a pending removal.
    if (wide(m, 8) != (wlan ? wlanResponseType : 8u))
      return;
    int64_t code = -1;
    bool seen = false;
    for (auto &[k, v] : fields(m, 16)) {
      if (k != 33)
        continue;
      if (seen || v.size() != 4) {
        code = -1;
        break;
      }
      seen = true;
      code = wide(v, 0);
    }
    if (!code && wlan && num(q.front(), 16) == 1027) {
      unsigned radio = u(q.front(), 20), index = u(q.front(), 21);
      // A replacement deletes and then sets the same slot within one queue.
      bool replacement = any_of(q.begin(), q.end(), [&](const string &frame) {
        return u(frame, 11) == 1 && num(frame, 16) == 1024 &&
               u(frame, 20) == radio && u(frame, 21) == index;
      });
      if (!replacement)
        removeSlot(slot(radio, index));
    }
    finishStep(code);
  }
  void tick() {
    pruneRequests(nowSec());
    if (assembly.id >= 0 && nowSec() >= assembly.until)
      assembly = {};
    while (!recent.empty() && recent.front().until <= nowSec())
      recent.pop_front();
    if (!ready()) {
      ERR_clear_error();
      long timer = DTLSv1_handle_timeout(ssl.get());
      if (timer < 0) {
        handshake.finish(handshake.reason(ERR_peek_last_error()));
        throw runtime_error("DTLS timer failed");
      }
      if (timer > 0) ++handshake.retransmits;
      flush();
    } else if (!q.empty() && !sent) {
      transmit();
    } else if (!q.empty() && nowSec() - sent >= 4) {
      if (++retries > 4) {
        finishStep(-2);
      } else
        transmit();
    }
  }
};

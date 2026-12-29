// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "controller.hpp"
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
// JSON exceptions may include raw configuration tokens, including Wi-Fi keys.
inline const char *publicError(const exception &e) {
  return dynamic_cast<const J::exception *>(&e) ? "Invalid JSON data" : e.what();
}
struct FD {
  int n;
  explicit FD(int f) : n(f) {
    if (f < 0)
      throw runtime_error(strerror(errno));
  }
  ~FD() { close(n); }
  operator int() const { return n; }
  FD(const FD &) = delete;
};
// Single-threaded local NDJSON stream. Never wait on a subscriber while
// processing CAPWAP. Drop lagging peers rather than skipping a transition.
struct Subscribers {
  struct Reader {
    unique_ptr<FD> fd;
    string pending;
    size_t offset = 0;
  };
  vector<Reader> readers;
  long heartbeat = nowSec();
  static string line(const J &j) {
    return j.dump(-1, ' ', false, J::error_handler_t::replace) + "\n";
  }
  void subscribe(int fd, Controller &ac) {
    require(readers.size() < 4, "Subscriber limit reached");
    J first = ac.associations();
    first["type"] = "snapshot";
    string data = line(first);
    require(data.size() <= (2u << 20), "Snapshot too large");
    readers.push_back({make_unique<FD>(fcntl(fd, F_DUPFD_CLOEXEC, 0)), move(data)});
  }
  void publish(const J &data) {
    if (readers.empty())
      return;
    string msg = line(data);
    for (auto it = readers.begin(); it != readers.end();) {
      // Compact only under pressure or once most of the buffer drained.
      if (it->offset && (it->offset >= it->pending.size()/2 ||
                         it->pending.size()+msg.size() > (2u << 20))) {
        it->pending.erase(0, it->offset);
        it->offset = 0;
      }
      if (it->pending.size() + msg.size() > (2u << 20))
        it = readers.erase(it);
      else {
        it->pending += msg;
        ++it;
      }
    }
  }
  void flush(const Controller &ac) {
    if (nowSec() - heartbeat >= 15) {
      heartbeat = nowSec();
      publish({{"type","heartbeat"},{"instance",ac.instance},{"sequence",ac.sequence}});
    }
    for (auto it = readers.begin(); it != readers.end();) {
      auto &r = *it;
      pollfd p{*r.fd, 0, 0};
      if (poll(&p, 1, 0) > 0 && (p.revents & (POLLHUP | POLLERR))) {
        it = readers.erase(it);
        continue;
      }
      if (!r.pending.empty()) {
        auto sent = send(*r.fd, r.pending.data()+r.offset, r.pending.size()-r.offset,
                         MSG_DONTWAIT | MSG_NOSIGNAL);
        if (sent > 0) {
          r.offset += size_t(sent);
          if (r.offset == r.pending.size()) {
            string().swap(r.pending);
            r.offset = 0;
          }
        } else if (!sent || (errno != EINTR && errno != EAGAIN && errno != EWOULDBLOCK)) {
          it = readers.erase(it);
          continue;
        }
      }
      ++it;
    }
  }
};

// One bounded operation per peer per poll. A client that stops reading
// must not block AP traffic or get an error appended to a partial reply.
struct ControlPeers {
  static constexpr size_t limit = 4u << 20;
  struct Peer {
    unique_ptr<FD> fd;
    long deadline;
    string data;
    size_t sent = 0;
    bool replying = false;
    shared_ptr<const string> snapshot{};
    const string &payload() const { return snapshot ? *snapshot : data; }
  };
  vector<Peer> peers;
  void acceptPeer(int fd) {
    auto owner = make_unique<FD>(fd);
    if (peers.size() < 8)
      peers.push_back({move(owner), nowSec()+5, {}});
  }
  void prepare(vector<pollfd> &fds) const {
    for (auto &p : peers)
      fds.push_back({*p.fd, short(p.replying ? POLLOUT : POLLIN), 0});
  }
  bool receive(Peer &p, Controller &ac, Subscribers &streams,
               shared_ptr<const string> &batch) {
    char buf[4096];
    auto n = recv(*p.fd, buf, sizeof buf, MSG_DONTWAIT);
    if (n < 0) return errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK;
    try {
      p.data.append(buf, n);
      auto end = p.data.find('\n');
      require(min(end, p.data.size()) < 16384, "Request too large");
      if (end == string::npos && n) return true;
      if (p.data.empty()) return false;
      auto request = J::parse(p.data.substr(0, end));
      if (val(request,"method") == "watch") {
        streams.subscribe(*p.fd, ac);
        return false;
      }
      const bool status = val(request,"method") == "status";
      if (!status || !batch) {
        size_t queued = 0;
        set<const string *> counted;
        for (const auto &other : peers)
          if (other.replying && counted.insert(&other.payload()).second)
            queued += other.payload().size();
        require(queued < limit, "Controller busy");
      }
      if (status) {
        if (!batch) batch = make_shared<const string>(ac.statusLine(limit));
        p.snapshot = batch;
        string().swap(p.data);
      } else if (val(request, "method") == "events") {
        p.data = ac.eventLine(request);
      } else {
        p.data = Subscribers::line(ac.call(request));
        require(p.data.size() <= limit, "Response too large");
      }
    } catch (const exception &e) {
      p.data = Subscribers::line({{"error", publicError(e)}});
    }
    p.deadline = nowSec()+5;
    p.replying = true;
    return true;
  }
  void service(const pollfd *ready, Controller &ac, Subscribers &streams) {
    // Iterate in arrival order and compact after processing the poll set.
    // Share only within this poll and stop at the first non-status
    // operation. Later polls cannot reuse this batch. Test deadlines at
    // poll readiness so building the first reply cannot expire its peers.
    const long readyAt = nowSec();
    shared_ptr<const string> batch;
    bool dispatched = false;
    for (auto &p : peers) {
      short events = (ready++)->revents;
      if (readyAt >= p.deadline || (events & (POLLERR | POLLNVAL))) {
        p.fd.reset();
      } else if (p.replying && (events & (POLLOUT | POLLHUP))) {
        const auto &out = p.payload();
        auto n = send(*p.fd, out.data()+p.sent, out.size()-p.sent,
                      MSG_DONTWAIT | MSG_NOSIGNAL);
        if (n > 0) p.sent += size_t(n);
        if (p.sent == out.size() || !n ||
            (n < 0 && errno != EINTR && errno != EAGAIN && errno != EWOULDBLOCK))
          p.fd.reset();
      } else if (!p.replying && !dispatched && (events & (POLLIN | POLLHUP))) {
        if (!receive(p, ac, streams, batch)) p.fd.reset();
        dispatched = !p.snapshot;
      }
    }
    peers.erase(remove_if(peers.begin(), peers.end(),
                          [](const Peer &p) { return !p.fd; }), peers.end());
  }
};

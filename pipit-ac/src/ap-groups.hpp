// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "protocol.hpp"
#include <climits>
#include <string_view>

// Local inventory metadata. Save a group deletion and all its membership
// changes together, independently of wireless profiles and provisioning.
struct APGroups {
  static constexpr unsigned limit = 64;
  int last = 0;
  map<string, string> names, members;

  string group(const string &ap) const {
    auto it = members.find(ap);
    return it == members.end() ? "default" : it->second;
  }

  static string label(string_view input) {
    // JSON already validated UTF-8. Trim the printable spaces accepted by
    // LuCI's text field, then count Unicode code points.
    constexpr string_view spaces = " \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006"
                                   "\u2007\u2008\u2009\u200a\u202f\u205f\u3000\ufeff";
    size_t first = input.size(), end = 0;
    for (size_t i = 0; i < input.size();) {
      const size_t start = i++;
      while (i < input.size() && (input[i] & 192) == 128) ++i;
      const auto ch = input.substr(start, i - start);
      const unsigned char c = ch.front();
      require(c >= 0x20 && c != 0x7f && !(c == 0xc2 && uint8_t(ch.back()) < 0xa0) &&
              ch != "\u2028" && ch != "\u2029", "Invalid AP group name");
      if (spaces.find(ch) == string_view::npos) {
        first = min(first, start);
        end = i;
      }
    }
    require(end > first, "Invalid AP group name");
    auto name = input.substr(first, end - first);
    require(count_if(name.begin(), name.end(),
                     [](unsigned char c){ return (c & 192) != 128; }) <= 50, "Invalid AP group name");
    return string(name);
  }

  static string key(string name) {
    for (char &c : name)
      if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
    require(name != "default" && name != "默认" && name != "預設", "Reserved AP group name");
    return name;
  }

  void load(const J &data) {
    if (!data.contains("ap_groups")) return; // Older databases.
    const auto &book = data.at("ap_groups"), &rows = book.at("names");
    const auto &serial = book.at("last");
    require(rows.is_object() && rows.size() <= limit && serial.is_number_integer() &&
            serial.get<uint64_t>() <= INT_MAX, "Invalid AP groups");
    last = serial.get<int>();
    set<string> labels;
    for (const auto &[id, value] : rows.items()) {
      require(id.size() >= 2 && id.front() == 'g' && id[1] != '0' &&
              number(id.substr(1), 1, last) && value.is_string(), "Invalid AP group");
      const auto name = label(value.get<string>());
      require(value == name, "Invalid saved AP group name");
      require(labels.insert(key(name)).second, "Duplicate AP group name");
      names.emplace(id, name);
    }
  }

  J list() const {
    J rows = J::array();
    for (const auto &[id, name] : names)
      rows.push_back({{"id", id}, {"name", name}});
    return rows;
  }

  void setName(const string &id, const string &input) {
    const auto name = label(input), folded = key(name);
    for (const auto &[other, value] : names)
      require(other == id || key(value) != folded, "Duplicate AP group name");
    names[id] = name;
  }
  string create(const string &name) {
    require(names.size() < limit && last < INT_MAX, "AP group limit reached");
    auto id = "g" + to_string(last + 1);
    setName(id, name);
    ++last;
    return id;
  }
  void remove(const string &id, const string &expected) {
    require(names.at(id) == expected, "AP group name changed");
    names.erase(id);
    for (auto it = members.begin(); it != members.end();) {
      if (it->second == id) it = members.erase(it);
      else ++it;
    }
  }
};

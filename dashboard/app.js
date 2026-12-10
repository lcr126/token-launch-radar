// Token Launch Radar dashboard — renders board.json with no network.
// Data arrives from ../data.js (window.TOKEN_RADAR_BOARD); if that is
// missing it falls back to fetching ../board.json, then board.json.
(function () {
  "use strict";
  var state = { q: "", category: "", chain: "", tier: "", sort: "implied" };
  var BOARD = null;

  function fmtUsd(v) {
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(0) + "K";
    return "$" + Math.round(v);
  }
  function fmtPct(v) {
    if (v === null || v === undefined) return "—";
    var s = (v > 0 ? "+" : "") + v.toFixed(1) + "%";
    return s;
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function $(id) { return document.getElementById(id); }

  function loadBoard() {
    if (window.TOKEN_RADAR_BOARD && window.TOKEN_RADAR_BOARD.rows) {
      return Promise.resolve(window.TOKEN_RADAR_BOARD);
    }
    return fetch("../board.json").then(function (r) {
      if (!r.ok) throw new Error("no board");
      return r.json();
    }).catch(function () {
      return fetch("board.json").then(function (r) { return r.json(); });
    });
  }

  function tierTag(row) {
    if (row.tier === "A-watchlist") return '<span class="tag watch">Watchlist</span>';
    if (row.tier === "S-extended-staking") return '<span class="tag staking">Staking · ext.</span>';
    return '<span class="tag">Below floor</span>';
  }

  function filteredRows() {
    var rows = BOARD.rows.filter(function (r) {
      if (state.q) {
        var q = state.q.toLowerCase();
        if (r.name.toLowerCase().indexOf(q) === -1 && r.slug.toLowerCase().indexOf(q) === -1) return false;
      }
      if (state.category && (r.category || "") !== state.category) return false;
      if (state.chain && r.chains.indexOf(state.chain) === -1) return false;
      if (state.tier && r.tier !== state.tier) return false;
      return true;
    });
    var sorters = {
      implied: function (a, b) { return b.impliedValueUsd - a.impliedValueUsd; },
      tvl: function (a, b) { return b.tvlUsd - a.tvlUsd; },
      growth: function (a, b) { return (b.change_7d || -999) - (a.change_7d || -999); },
      confidence: function (a, b) { return b.confidence - a.confidence; },
      name: function (a, b) { return a.name.localeCompare(b.name); }
    };
    rows.sort(sorters[state.sort] || sorters.implied);
    return rows;
  }

  function renderStats() {
    var total = BOARD.rows.reduce(function (n, r) { return n + r.impliedValueUsd; }, 0);
    $("stats").innerHTML =
      stat("Protocols on board", String(BOARD.rows.length)) +
      stat("Watchlist covered", BOARD.meta.watchlist_covered + " / " + BOARD.meta.watchlist_total) +
      stat("Total implied value", fmtUsd(total), "green") +
      stat("Snapshot", esc(BOARD.meta.snapshot_as_of));
    $("metaLine").textContent =
      "Snapshot " + BOARD.meta.snapshot_as_of + " · DefiLlama protocols list" +
      " · floor $" + (BOARD.meta.floor_usd / 1e6).toFixed(0) + "M · " + BOARD.rows.length + " protocols";
    $("fineLine").textContent =
      "Source: " + BOARD.meta.snapshot_source + " · Payout wallet " + BOARD.meta.payout_wallet +
      " · Implied values are this entry's own claim, not a prediction of a token launch.";
    function stat(label, value, cls) {
      return '<div class="stat"><div class="label">' + label + '</div><div class="value' + (cls ? " " + cls : "") + '">' + esc(value) + "</div></div>";
    }
  }

  function renderFilters() {
    var cats = [], chains = [];
    BOARD.rows.forEach(function (r) {
      if (r.category && cats.indexOf(r.category) === -1) cats.push(r.category);
      r.chains.forEach(function (c) { if (chains.indexOf(c) === -1) chains.push(c); });
    });
    cats.sort(); chains.sort();
    var catSel = $("categoryFilter"), chainSel = $("chainFilter");
    cats.forEach(function (c) {
      var o = document.createElement("option"); o.value = c; o.textContent = c; catSel.appendChild(o);
    });
    chains.forEach(function (c) {
      var o = document.createElement("option"); o.value = c; o.textContent = c; chainSel.appendChild(o);
    });
  }

  function renderRows() {
    var rows = filteredRows();
    var tbody = $("rows");
    tbody.innerHTML = rows.map(function (r) {
      var chg = r.change_7d === null ? '<span>—</span>' :
        '<span class="' + (r.change_7d >= 0 ? "up" : "down") + '">' + fmtPct(r.change_7d) + "</span>";
      return "<tr data-slug=\"" + esc(r.slug) + "\">" +
        "<td class=\"num\">" + r.rank + "</td>" +
        "<td class=\"nameCell\"><b>" + esc(r.name) + "</b><br><span class=\"slug\">" + esc(r.slug) + "</span> " + tierTag(r) + "</td>" +
        "<td>" + esc(r.category || "—") + "</td>" +
        "<td>" + esc(r.chains.slice(0, 2).join(", ")) + (r.chains.length > 2 ? " +" + (r.chains.length - 2) : "") + "</td>" +
        "<td class=\"num\">" + fmtUsd(r.tvlUsd) + "</td>" +
        "<td class=\"num\">" + chg + "</td>" +
        "<td class=\"num imp\">" + fmtUsd(r.impliedValueUsd) + "</td>" +
        "<td class=\"num\">" + r.multipleUsed.toFixed(2) + "×</td>" +
        "<td class=\"num\"><span class=\"conf\">" + r.confidence + "</span></td>" +
        "</tr>";
    }).join("");
    $("emptyMsg").hidden = rows.length > 0;
    $("countLine").textContent =
      "Showing " + rows.length + " of " + BOARD.rows.length + " protocols · sorted by " + $("sortBy").selectedOptions[0].textContent;
    tbody.querySelectorAll("tr").forEach(function (tr) {
      tr.addEventListener("click", function () { openDetail(tr.getAttribute("data-slug")); });
    });
  }

  function openDetail(slug) {
    var r = BOARD.rows.filter(function (x) { return x.slug === slug; })[0];
    if (!r) return;
    var body = $("detailBody");
    var comps = r.comparables.map(function (c) {
      return "<tr><td>" + esc(c.name) + "</td><td>" + fmtUsd(c.tvlUsd) + "</td><td>" + fmtUsd(c.mcapUsd) + "</td><td>" + c.ratio.toFixed(2) + "×</td></tr>";
    }).join("");
    var steps = r.farmPlan.steps.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("");
    var risks = r.farmPlan.risks.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("");
    body.innerHTML =
      "<h2>" + esc(r.name) + "</h2>" +
      '<p class="dsub">#' + r.rank + " · " + esc(r.slug) + " · " + esc(r.category || "—") + " · " + tierTag(r) + "</p>" +
      '<div class="kv">' +
      "<div><div class=\"k\">TVL</div><div class=\"v\">" + fmtUsd(r.tvlUsd) + "</div></div>" +
      "<div><div class=\"k\">Implied value</div><div class=\"v\" style=\"color:var(--green)\">" + fmtUsd(r.impliedValueUsd) + "</div></div>" +
      "<div><div class=\"k\">7d change</div><div class=\"v\">" + fmtPct(r.change_7d) + "</div></div>" +
      "<div><div class=\"k\">Confidence</div><div class=\"v\">" + r.confidence + " / 100</div></div>" +
      "<div><div class=\"k\">Chains</div><div class=\"v\" style=\"font-size:14px\">" + esc(r.chains.join(", ")) + "</div></div>" +
      "<div><div class=\"k\">Tracked since</div><div class=\"v\" style=\"font-size:14px\">" + esc(r.listed_at || "—") + "</div></div>" +
      "</div>" +
      "<h3>Why this value</h3><p>" + esc(r.reasoning) + "</p>" +
      "<p>" + esc(r.narrative) + "</p>" +
      "<h3>Comparables — tokenized peers</h3>" +
      '<table class="comp"><thead><tr><th>Protocol</th><th>TVL</th><th>Mkt cap</th><th>MCap/TVL</th></tr></thead><tbody>' + comps + "</tbody></table>" +
      "<p>Multiple used: <b>" + r.multipleUsed.toFixed(2) + "×</b> (" + esc(r.multipleSource) + ").</p>" +
      "<h3>Farm plan</h3><ol>" + steps + "</ol>" +
      "<p><b>Cadence:</b> " + esc(r.farmPlan.cadence) + "<br><b>Estimated cost:</b> " + esc(r.farmPlan.estimatedCostUsd) +
      "<br><b>Time:</b> " + esc(r.farmPlan.estimatedTimeWeeks) + " weeks</p>" +
      "<h3>Risks</h3><ul>" + risks + "</ul>";
    $("detail").hidden = false;
    document.querySelectorAll("#rows tr").forEach(function (tr) {
      tr.classList.toggle("selected", tr.getAttribute("data-slug") === slug);
    });
    if (location.hash.indexOf("focus=farm") !== -1) {
      var heads = $("detailBody").querySelectorAll("h3");
      for (var i = 0; i < heads.length; i++) {
        if (heads[i].textContent === "Farm plan") {
          $("detail").scrollTop = heads[i].offsetTop - 16;
          break;
        }
      }
    } else if (window.innerWidth < 1100) {
      $("detail").scrollIntoView({ behavior: "smooth" });
    }
  }

  function closeDetail() {
    $("detail").hidden = true;
    document.querySelectorAll("#rows tr").forEach(function (tr) { tr.classList.remove("selected"); });
    if (location.hash.indexOf("detail=") === 1) history.replaceState(null, "", location.pathname + location.search);
  }

  function applyHash() {
    var h = location.hash.replace(/^#/, "");
    var parts = h.split("&");
    var changed = false;
    parts.forEach(function (part) {
      var kv = part.split("=");
      if (kv[0] === "detail" && kv[1]) openDetail(decodeURIComponent(kv[1]));
      if (kv[0] === "cat" && kv[1]) {
        state.category = decodeURIComponent(kv[1]);
        $("categoryFilter").value = state.category;
        changed = true;
      }
      if (kv[0] === "chain" && kv[1]) {
        state.chain = decodeURIComponent(kv[1]);
        $("chainFilter").value = state.chain;
        changed = true;
      }
    });
    if (changed) renderRows();
  }

  function bind() {
    $("search").addEventListener("input", function (e) { state.q = e.target.value; renderRows(); });
    $("categoryFilter").addEventListener("change", function (e) { state.category = e.target.value; renderRows(); });
    $("chainFilter").addEventListener("change", function (e) { state.chain = e.target.value; renderRows(); });
    $("tierFilter").addEventListener("change", function (e) { state.tier = e.target.value; renderRows(); });
    $("sortBy").addEventListener("change", function (e) { state.sort = e.target.value; renderRows(); });
    $("closeDetail").addEventListener("click", closeDetail);
    window.addEventListener("hashchange", applyHash);
  }

  loadBoard().then(function (board) {
    BOARD = board;
    renderStats();
    renderFilters();
    bind();
    renderRows();
    applyHash();
  }).catch(function (err) {
    document.getElementById("metaLine").textContent = "Could not load board data: " + err.message;
  });
})();

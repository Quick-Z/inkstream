// 实验留在当前页面。只将白名单中的计数、时延和固定状态写入匿名汇总。
function append(root, tag, text, id) {
  const node = document.createElement(tag);
  if (id) node.id = id;
  node.textContent = text;
  root.append(node);
  return node;
}

function button(root, title, fn, id) {
  const control = append(root, "button", title, id);
  control.type = "button";
  control.className = "btn";
  control.onclick = fn;
  return control;
}

const comparisons = ["DB", "CA", "BA", "DC"];
const percent = (rate) => (rate == null ? "无数据" : Number((100 * rate).toFixed(1)) + "%");

function sameSuggestions(round, pair) {
  const [a, b] = round.rows
    .filter((row) => pair.includes(row.group))
    .map((row) =>
      JSON.stringify(
        row.ideas
          .map(({ title, format, reader, angle, verify }) => JSON.stringify([title, format, reader, angle, verify]))
          .sort()
      )
    );
  return a === b;
}

function showCandidate(parent, idea) {
  const card = append(parent, "article", "");
  append(card, "small", idea.format);
  append(card, "h2", idea.title);
  append(card, "p", "写给 " + idea.reader).className = "trial-reader";
  append(card, "p", idea.angle);
  append(card, "p", "待验证 · " + idea.verify).className = "trial-next";
}

function score(rounds) {
  const pairs = {},
    skipped = {};
  for (const pair of comparisons) {
    skipped[pair] = 0;
    const counts = { first: 0, second: 0, tie: 0, neither: 0, valid: 0, missing: 0, unavailable: 0 };
    for (const round of rounds) {
      const choice = round.votes[pair];
      if (choice === "skip") skipped[pair]++;
      else if (choice) {
        counts[choice]++;
        counts.valid++;
      } else if (
        sameSuggestions(round, pair) ||
        round.rows.some((row) => pair.includes(row.group) && !row.ideas.length)
      )
        counts.unavailable++;
      else counts.missing++;
    }
    pairs[pair] = { ...counts, rate: counts.valid ? counts.first / counts.valid : null };
  }
  const adoption = { accepted: 0, reviewed: 0 };
  for (const { decisions } of rounds) {
    for (const answer of Object.values(decisions)) {
      if (answer) adoption.reviewed++;
      if (answer === "yes") adoption.accepted++;
    }
  }
  adoption.rate = adoption.reviewed ? adoption.accepted / adoption.reviewed : null;
  return { pairs, skipped, adoption };
}

function aggregate(rounds) {
  return {
    ...score(rounds),
    runs: rounds.map((round) => ({
      searchMs: round.searchTime,
      searchCalls: round.searchCalls,
      arms: round.rows.map(({ group, calls, ms, note, ideas, sources, history, stats }) => ({
        group,
        calls,
        ms,
        note,
        ...stats,
        count: ideas.length,
        cited: ideas.filter((r) => r.sources?.length).length,
        associated: ideas.filter((r) => r.history?.length).length,
        sourceCount: sources.length,
        historyCount: history.length,
        fee: null
      }))
    }))
  };
}

export function createLab({ output, status, render }) {
  const rounds = [];
  function blindTest(round, root) {
    const pair = round.active;
    if (!round.votes[pair] && (round.revealed || [...pair].some((key) => round.exposed.has(key)))) {
      append(root, "p", "已揭晓本对涉及的方案，不能再计入盲选。请在新一轮中优先比较这一对。");
      return;
    }
    const arms = round.order[pair].map((id) => round.rows.find((r) => r.group === id));
    if (arms.some((r) => !r.ideas.length)) {
      append(root, "p", "有一组没有可评选题，单列本轮。");
      return;
    }
    if (sameSuggestions(round, pair)) {
      append(root, "p", "两组提案内容相同，仅展示一份，不计入盲测偏好。");
      arms[0].ideas.forEach((idea) => showCandidate(root, idea));
      return;
    }
    append(root, "h3", round.votes[pair] ? "核对依据与写作意愿" : "哪组提案更值得动笔？");
    const grid = append(root, "div", "");
    grid.className = "trial-grid";
    const picked = round.votes[pair];
    arms.forEach(({ group, ideas, history, sources }, i) => {
      const col = append(grid, "section", "");
      const name = i ? "方案二" : "方案一";
      col.setAttribute("aria-label", name);
      append(col, "strong", name + (picked ? " · " + group + " 组" : ""));
      ideas.forEach((idea, index) => {
        if (!picked) return showCandidate(col, idea);
        render(col, [idea], history, sources);
        const name = group + index;
        const label = append(col, "label", "这条愿意动笔吗？");
        const select = append(label, "select", "");
        select.className = "input";
        for (const [value, text] of [
          ["", "未评"],
          ["yes", "愿意"],
          ["no", "暂不写"]
        ]) {
          append(select, "option", text).value = value;
        }
        select.value = round.decisions[name] || "";
        select.onchange = () => {
          round.decisions[name] = select.value;
          refresh();
        };
      });
    });
    const reason = append(root, "label", "选择理由（仅本页）");
    const note = append(reason, "input", "");
    note.className = "input";
    note.value = round.reasons[pair] || "";
    note.oninput = () => {
      round.reasons[pair] = note.value;
    };
    if (!picked) {
      const choices = append(root, "div", "");
      choices.className = "trial-choices";
      const options = arms.map((r, i) => [i ? "选方案二" : "选方案一", r.group === pair[0] ? "first" : "second"]);
      for (const [name, value] of [...options, ["平局", "tie"], ["都不写", "neither"], ["跳过本对", "skip"]]) {
        button(choices, name, () => {
          round.votes[pair] = value;
          for (const key of pair) round.exposed.add(key);
          const report = output.querySelector("#trial-report");
          if (pair === "DB" || round.exposed.has("D") || round.exposed.has("B")) report.hidden = false;
          root.replaceChildren();
          blindTest(round, root);
          refresh();
        });
      }
    } else
      append(
        root,
        "p",
        "已记录 · " +
          { first: pair[0] + " 组", second: pair[1] + " 组", tie: "平局", neither: "都不写", skip: "跳过" }[picked]
      );
  }

  function refresh() {
    const stats = aggregate(rounds);
    output.querySelector("#aggregate").textContent = JSON.stringify(stats, null, 2);
    const el = output.querySelector("#scores");
    el.replaceChildren();
    for (const [pair, c] of Object.entries(stats.pairs)) {
      append(
        el,
        "p",
        pair[0] +
          " 对 " +
          pair[1] +
          " · 前者偏好率 " +
          percent(c.rate) +
          " · 有效 " +
          c.valid +
          " 对（胜 " +
          c.first +
          " / 负 " +
          c.second +
          " / 平 " +
          c.tie +
          " / 都不写 " +
          c.neither +
          "）· 缺评 " +
          c.missing +
          " · 跳过 " +
          stats.skipped[pair] +
          " · 不可评 " +
          c.unavailable
      );
    }
    append(
      el,
      "p",
      "提案采纳率 " + percent(stats.adoption.rate) + " · 评审 " + stats.adoption.reviewed + " 条 · 仅代表动笔意愿"
    );
  }
  function show(round, replay = false) {
    output.replaceChildren();
    status.textContent =
      (replay ? "离线重放" : "四组对照") + " · " + round.model + " · 截止 " + new Date(round.cutoff).toLocaleString();
    const menu = append(output, "div", "");
    menu.className = "trial-tabs";
    const blind = append(output, "section", "", "blind");
    comparisons.forEach((key, i) => {
      const tab = button(menu, i ? "辅助 " + i : "主比较", () => {
        round.active = key;
        show(round, replay);
      });
      tab.setAttribute("aria-pressed", String(round.active === key));
    });
    blindTest(round, blind);
    const report = append(output, "details", "", "trial-report");
    report.hidden =
      !round.revealed &&
      !sameSuggestions(round, "DB") &&
      !round.exposed.has("D") &&
      !round.exposed.has("B") &&
      round.rows.filter((r) => "DB".includes(r.group)).every((r) => r.ideas.length);
    report.ontoggle = () => {
      if (report.open) round.revealed = true;
    };
    append(report, "summary", "查看四组结果 · 展开后结束本轮盲选");
    append(
      report,
      "p",
      round.direction +
        " · 最多 " +
        round.limit +
        " 条 · 共享检索 " +
        round.searchCalls +
        " 次 / " +
        round.searchTime +
        " ms · " +
        round.model +
        " · 费用未知"
    );
    append(
      report,
      "p",
      "预登记 · " + (round.plan.every(Boolean) ? round.plan.join(" / ") + " 个百分点" : "未完整登记，仅供探索")
    );
    for (const row of round.rows) {
      const block = append(report, "section", "");
      append(block, "h2", row.group + " 组 · " + row.note);
      append(
        block,
        "small",
        "写作 AI " + row.calls + " 次 · " + row.ms + " ms" + (row.sources.length ? " · 复用检索" : "")
      );
      render(block, row.ideas, row.history, row.sources);
    }
    const records = append(output, "details", "");
    append(records, "summary", "本页实验记录 · 关闭后清空");
    for (const [i, item] of rounds.entries()) {
      button(records, "重放第 " + (i + 1) + " 轮", () => show(item, true), item === round ? "replay" : "");
    }
    append(records, "div", "", "scores");
    append(records, "p", "脱敏汇总 · 费用未知时记录为 null");
    append(records, "pre", "", "aggregate");
    refresh();
  }
  return {
    recall() {
      if (rounds.length) show(rounds.at(-1), true);
    },
    addRound(round) {
      round.active = "DB";
      round.reasons = {};
      round.order = {};
      for (const key of comparisons) round.order[key] = Math.random() < 0.5 ? [...key] : [...key].reverse();
      round.votes = {};
      round.exposed = new Set();
      round.decisions = {};
      rounds.push(round);
      show(round);
    }
  };
}

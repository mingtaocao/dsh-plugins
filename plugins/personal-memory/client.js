window.__ModuleLoader__.load({
  id: "dsh-personal-memory",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;
    const pluginName = "拾忆";
    const sources = {
      dsh: { name: "DSH", color: "#5379d9" },
      deepseek: { name: "DeepSeek 网页版", color: "#4973d0" },
      chatgpt: { name: "ChatGPT", color: "#168365" },
      claude: { name: "Claude 网页版", color: "#b75d3d" },
      "claude-code": { name: "Claude Code", color: "#835fc5" },
      codex: { name: "Codex", color: "#475569" },
    };
    const projectName = path => path.split(/[\\/]/u).filter(Boolean).at(-1) || path;
    function projectLabels(paths) {
      const counts = new Map();
      for (const path of paths) {
        const name = projectName(path);
        counts.set(name, (counts.get(name) || 0) + 1);
      }
      return path => counts.get(projectName(path)) > 1 ? path : projectName(path);
    }
    const day = value => value?.slice(0, 10) || "日期未知";
    const recent = days => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const externalId = row => row.id.slice(row.source.length + 1);
    const evidenceSource = ref => ref.sessionId.slice(0, ref.sessionId.indexOf(":"));

    async function call(op, args = {}, signal) {
      const { files, ...input } = args;
      const body = files ? new FormData() : JSON.stringify({ op, ...input });
      if (files) {
        for (const [key, value] of Object.entries({ op, ...input })) body.append(key, value);
        for (const file of files) body.append("files", file);
      }
      const response = await fetch(new URL("api/dsh-personal-memory", document.baseURI), {
        method: "POST", signal, body,
        headers: files ? undefined : { "Content-Type": "application/json" },
      });
      if (!response.ok) throw Error("DSH 请求失败（" + response.status + "）");
      const reply = await response.json();
      if (!reply.ok) throw Error(reply.error);
      return reply.value;
    }

    function useRequest(op, args, reload = 0) {
      const key = args ? JSON.stringify(args) : "";
      const [request, setRequest] = useState({});
      useEffect(() => {
        if (!key) return;
        const controller = new AbortController();
        let timer, delay = op === "instructions" ? 400 : 50;
        async function load() {
          try {
            const value = await call(op, JSON.parse(key), controller.signal);
            if (controller.signal.aborted) return;
            setRequest({ key, op, value });
            if ((op === "desk" && (value.stats?.pending || value.stats?.scanning)) || (op === "list" && value.scan?.active) || ((op === "profile" || op === "instructions") && (value.scan?.active || value.pending))) {
              timer = setTimeout(load, op === "desk" ? Math.max(delay, 650) : delay);
              delay = Math.min(1000, delay * 4);
            }
          } catch (error) {
            if (!controller.signal.aborted) setRequest(previous => ({
              key, op, error: error.message,
              value: op === "list" && previous.key === key && previous.op === op ? previous.value : undefined,
            }));
          }
        }
        load();
        return () => { controller.abort(); clearTimeout(timer); };
      }, [op, key, reload]);
      return request.key === key && request.op === op ? request : { loading: !!key };
    }

    function Pager({ offset, total, move }) {
      if (total <= 30) return null;
      return h("nav", { className: "dpm-row dpm-pager", "aria-label": "分页" },
        h("button", { disabled: offset < 30, onClick: () => move(offset - 30) }, "上一页"),
        h("span", null, (offset + 1) + "–" + Math.min(offset + 30, total) + " / " + total),
        h("button", { disabled: offset + 30 >= total, onClick: () => move(offset + 30) }, "下一页"));
    }

    function Source({ id }) {
      const source = sources[id];
      return h("span", { className: "dpm-source" },
        h("span", { className: "dpm-dot", style: { backgroundColor: source.color }, "aria-hidden": true }), source.name);
    }

    function Highlight({ text, query }) {
      if (!query) return text;
      const terms = [...new Set(query.trim().split(/\s+/u))].filter(Boolean).sort((a, b) => b.length - a.length);
      if (!terms.length) return text;
      const literal = term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return text.split(new RegExp("(" + terms.map(literal).join("|") + ")", "giu")).map((part, index) =>
        index % 2 ? h("mark", { key: index }, part) : part);
    }

    function ImportDialog({ directories, rescan, initialSource, counts, includeImports, close, changed, imported }) {
      const dialog = useRef(null);
      const [source, setSource] = useState(initialSource);
      const [project, setProject] = useState("");
      const [files, setFiles] = useState([]);
      const [preview, setPreview] = useState(null);
      const [problem, setProblem] = useState("");
      const [busy, setBusy] = useState(false);
      const [permission, setPermission] = useState(!!includeImports);
      const local = source === "codex" || source === "claude-code";
      useEffect(() => { dialog.current.showModal(); }, []);
      useEffect(() => { setPermission(!!includeImports); }, [includeImports]);

      function choose(next) {
        const eligible = local ? next.filter(file => source === "codex" ? /^rollout-.*\.jsonl$/i.test(file.name) :
          /\.jsonl$/i.test(file.name) && !/(?:^|\/)(?:subagents|agent-[^/]*\.jsonl)(?:\/|$)/i.test(file.webkitRelativePath || file.name)) : next;
        setFiles(eligible);
        setPreview(null);
        setProblem(next.length && !eligible.length ? "所选范围没有找到会话文件。" : "");
      }

      async function act(run) {
        setProblem("");
        setBusy(true);
        try { await run(); }
        catch (error) { setProblem(error.message); }
        finally { setBusy(false); }
      }

      function upload(confirmed) {
        return act(async () => {
          if (files.reduce((n, file) => n + file.size, 0) > 48 * 1024 * 1024)
            throw Error("单批文件总大小不能超过 48 MiB。");
          const info = await call(confirmed ? "import" : "preview", { source, project, files });
          if (confirmed) imported(source, info);
          else setPreview(info);
        });
      }

      return h("dialog", { className: "dpm-dialog", ref: dialog, "aria-labelledby": "dpm-import-title",
        onCancel: e => { e.preventDefault(); if (!busy) close(); } },
        h("div", { className: "dpm-dialog-head dpm-row" },
          h("h2", { id: "dpm-import-title" }, "会话来源"), h("button", { onClick: close, disabled: busy, "aria-label": "关闭会话来源" }, "关闭")),
        h("div", { className: "dpm-row dpm-dialog-head" }, h("strong", null, "自动识别 · DSH 所在电脑"),
          h("button", { disabled: busy, onClick: () => act(rescan) }, "重新扫描")),
        h("p", null, "DSH 直接读取宿主会话。以下目录自动同步，无需手动导入。"),
        !directories && h("small", { role: "status" }, "正在检查本机目录…"),
        directories?.map(row => h("div", { key: row.dir, className: "dpm-auto-dir" },
          h("div", { className: "dpm-row" }, h(Source, { id: row.source }),
            h("strong", null, row.state === "missing" ? "未找到目录" : row.state === "unavailable" ? "无法访问" :
              row.count + " 个会话"),
            !!row.failed && h("small", null, row.failed + " 项读取失败"),
            !!row.partial && h("small", null, row.partial + " 个文件含跳过的记录")),
          h("small", null, row.dir))),
        h("h3", null, "手动导入 · 自定义目录或导出文件"),
        h("div", { className: "dpm-import-sources" }, Object.keys(sources).filter(id => id !== "dsh").map(id =>
          h("button", { key: id, type: "button", "aria-pressed": source === id, disabled: busy,
            onClick: () => { setSource(id); choose([]); } }, h(Source, { id }), h("small", null, counts[id] || 0, " 个会话")))),
        h("p", null, local ? "仅需选择其他位置的文件或自定义目录。同编号会话优先显示本机版本。"
          : source === "deepseek" ? "选择 DeepSeek 网页版导出的 deepseek_data ZIP，或 chat_sessions 里的会话 JSON。"
            : "选择官方导出 ZIP，也可以直接选择会话 JSON。"),
        source === "chatgpt" && h("a", { href: "https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data",
          target: "_blank", rel: "noreferrer" }, "在 ChatGPT 中导出数据"),
        h("form", { onSubmit: event => { event.preventDefault(); if (files.length) upload(false); } },
          h("label", { className: "dpm-file", key: source, onDragOver: e => e.preventDefault(),
            onDrop: e => { e.preventDefault(); if (!busy) choose(Array.from(e.dataTransfer.files)); } },
            h("strong", null, files.length ? "已选 " + files.length + " 个文件" : "选择或拖入会话文件"),
            h("input", { type: "file", accept: local ? ".jsonl" : ".zip,.json", multiple: true,
              "aria-label": "会话文件", disabled: busy, onChange: e => choose(Array.from(e.target.files)) }),
            h("small", null, files.length ? files.slice(0, 3).map(file => file.name).join("、") : "每批最多 48 MiB")),
          local && h("label", { className: "dpm-directory" }, "或选择会话目录",
            h("input", { key: source, type: "file", webkitdirectory: "", disabled: busy,
              "aria-label": "选择会话目录", onChange: e => choose(Array.from(e.target.files)) })),
          h("div", { className: "dpm-row dpm-import-actions" },
            h("input", { "aria-label": "归入项目", placeholder: "项目标签（选填）", value: project, disabled: busy,
              onChange: e => { setProject(e.target.value); setPreview(null); } }),
            h("button", { disabled: busy || !files.length }, busy ? "处理中…" : "预览导入"))),
        problem && h("p", { className: "dpm-error", role: "alert" }, problem),
        preview && h("div", { className: "dpm-import-preview" },
          h("strong", null, importSummary(preview)),
          h("ul", null, preview.examples.map(row => h("li", { key: row.id }, row.title, " · ", row.messages, " 条消息"))),
          h("button", { className: "dpm-primary", disabled: busy || !(preview.added || preview.updated),
            onClick: () => upload(true) }, "确认导入")),
        h("label", { className: "dpm-privacy" },
          h("input", { type: "checkbox", checked: permission, disabled: busy || includeImports === undefined,
            onChange: e => {
              const enabled = e.target.checked;
              act(async () => { await call("permission", { enabled }); setPermission(enabled); changed(); });
            } }),
          h("span", null, "允许 DSH 对话检索手动导入的会话", h("small", null, "自动识别的本机日志不在此授权内。手动导入的片段可交给当前模型。"))));
    }

    function importSummary(info) {
      return "新增 " + info.added + " · 更新 " + info.updated + " · 已存在 " + info.same + " · 跳过 " + info.skipped;
    }

    const categories = {
      decision: { label: "关键决定", empty: "还没有已确认的决定。" },
      progress: { label: "已完成的进展", empty: "还没有已确认的进展。" },
      followup: { label: "待跟进", empty: "还没有待跟进事项。" },
    };

    function Evidence({ refs, open }) {
      if (!refs.length) return h("small", null, "手动添加");
      return h("details", { className: "dpm-evidence" },
        h("summary", null, refs.length === 1 ? "查看出处" : "查看 " + refs.length + " 条出处"),
        refs.map(ref => h("div", { className: "dpm-citation", key: ref.sessionId + ":" + ref.position },
          h("button", { onClick: () => open(ref) }, ref.title, " · #", ref.position, " ↗"),
          h("small", { className: "dpm-row" },
            sources[evidenceSource(ref)] && h(Source, { id: evidenceSource(ref) }), day(ref.at)),
          h("blockquote", null, ref.excerpt))));
    }

    const scopeLabel = scope => scope === "*" ? "全局" : scope || "仅自己";
    function Scope({ value, change }) {
      const [project, setProject] = useState(!!value && value !== "*");
      return h("div", { className: "dpm-row" },
        h("select", { "aria-label": "适用范围", value: project ? "project" : value || "",
          onChange: e => { setProject(e.target.value === "project"); change(e.target.value === "project" ? "" : e.target.value); } },
          h("option", { value: "" }, "仅自己"), h("option", { value: "*" }, "全局"),
          h("option", { value: "project" }, "指定工作区")),
        project && h("input", { "aria-label": "工作区完整路径", required: true, list: "dpm-paths",
          placeholder: "工作区完整路径", maxLength: 4096, value: value || "",
          onChange: e => change(e.target.value.trim() === "*" ? "" : e.target.value) }));
    }

    function Draft({ draft, cards, open, busy, action, types = categories, personal = false }) {
      const [items, setItems] = useState(() => draft.proposals.map(row => ({ ...row, accepted: !personal && !row.replace, target: row.replace ?? "" })));
      const edit = (id, patch) => setItems(current => current.map(row => row.id === id ? { ...row, ...patch } : row));
      const chosen = items.filter(row => row.accepted);
      const later = personal ? items.filter(row => !row.accepted && !row.ignore) : [];
      const fields = ({ id, title, detail, scope }) => ({ id, title, detail, scope });
      return h("section", { className: "dpm-draft", "aria-label": "回顾草稿" },
        h("div", { className: "dpm-recap-top dpm-row" },
          h("div", null, h("h2", null, personal ? "核对记忆草稿" : "核对回顾草稿"),
            h("small", null, draft.model, " · 检查了 ", draft.scanned, " 条消息",
              draft.remaining > 0 && " · 还有 " + draft.remaining + " 条可在下一批处理",
              draft.unreadable > 0 && " · " + draft.unreadable + " 个会话读取失败")),
          h("button", { disabled: busy, onClick: () => action("recap-discard", { id: draft.id }) }, "丢弃草稿")),
        personal && draft.sources?.length > 0 && h("details", { className: "dpm-input-sessions" },
          h("summary", null, "本批使用了 " + draft.sources.length + " 个 session"),
          draft.sources.map(row => h("div", { className: "dpm-row", key: row.id },
            h(Source, { id: row.source }), h("button", { onClick: () => open({ sessionId: row.id, position: row.position }) }, row.title),
            h("small", null, row.count, " 条用户消息")))),
        !items.length && h("p", null, personal ? "这批会话没有可长期保留的经验、规则或做法。" : "这批会话没有可补充的决定、进展或待跟进事项。"),
        items.map(row => {
          const previous = cards.find(card => card.id === row.target);
          const same = personal && cards.find(card => (card.scope || "") === (row.scope ?? previous?.scope ?? "") &&
            card.title.toLowerCase() === row.title.trim().toLowerCase());
          return h("article", { className: "dpm-draft-item", key: row.id },
            h("label", { className: "dpm-row dpm-draft-check" },
              personal ? h("select", { "aria-label": "审核决定", value: row.accepted ? "accept" : row.ignore ? "ignore" : "later",
                disabled: busy, onChange: e => edit(row.id, { accepted: e.target.value === "accept", ignore: e.target.value === "ignore" }) },
                h("option", { value: "later" }, "稍后处理"), h("option", { value: "accept" }, "接受"),
                h("option", { value: "ignore" }, "忽略")) :
              h("input", { type: "checkbox", checked: row.accepted, disabled: busy, onChange: e => edit(row.id, { accepted: e.target.checked }) }),
              h("strong", null, (previous ? "更新 · " : "") + types[row.category].label)),
            same && h("small", null, same.detail === row.detail ? "已有相同记忆，可忽略。" : "同名冲突，请选择更新或改名。"),
            personal && h("select", { "aria-label": "保存方式", disabled: busy, value: row.target,
              onChange: e => edit(row.id, { target: e.target.value, scope: cards.find(c => c.id === e.target.value)?.scope || "" }) },
              h("option", { value: "" }, "新增记忆"),
              cards.filter(card => card.id === row.replace || card.id === same?.id || card.id === row.target)
                .map(card => h("option", { key: card.id, value: card.id }, "更新 · " + card.title + " · " + scopeLabel(card.scope)))),
            personal && h(Scope, { key: row.target, value: row.scope ?? previous?.scope, change: scope => edit(row.id, { scope }) }),
            previous && h("div", { className: "dpm-previous" },
              h("strong", null, "现有记录 · ", previous.title), h("p", null, previous.detail),
              h(Evidence, { refs: previous.evidence, open })),
            h("input", { "aria-label": "标题", value: row.title, maxLength: 120, disabled: busy,
              onChange: e => edit(row.id, { title: e.target.value }) }),
            h("textarea", { "aria-label": "回顾内容", value: row.detail, maxLength: 600, rows: 3, disabled: busy,
              onChange: e => edit(row.id, { detail: e.target.value }) }),
            h(Evidence, { refs: row.evidence, open }));
        }),
        h("div", { className: "dpm-draft-submit dpm-row" },
          personal && h("small", null, "保留待审 " + later.length + " · 忽略 " + items.filter(row => row.ignore).length),
          !personal && chosen.length < items.length && h("small", null, "未选中的条目不会保存，本批消息仍会记为已处理。"),
          h("button", { className: "dpm-primary", disabled: busy || [...chosen, ...later].some(row => !row.title.trim() || !row.detail.trim()),
            onClick: () => action("recap-save", { review: { id: draft.id,
              later: later.map(fields), items: chosen.map(row => personal ? { ...fields(row), target: row.target } : fields(row)) } }) },
            chosen.length ? "保存 " + chosen.length + (personal ? " 条记忆" : " 条回顾") : later.length ? "保存待审草稿" : "标记这批已处理")));
    }

    // Keep a small workspace-local cache. Restoring a backup remounts Workspace.
    function useDiscovery(project, version, active, reload = 0) {
      const cache = useRef(new Map());
      const [, redraw] = useState(0);
      const key = JSON.stringify([version, project]);
      useEffect(() => {
        if (project == null) return;
        const controller = new AbortController();
        let timer, delay = 50;
        async function update() {
          let result;
          try {
            const value = await call("discover", { project, fast: true }, controller.signal);
            result = { value };
          } catch (error) { result = { value: cache.current.get(key)?.value, error: error.message }; }
          if (controller.signal.aborted) return;
          cache.current.set(key, result);
          if (cache.current.size > 10) cache.current.delete(cache.current.keys().next().value);
          redraw(n => n + 1);
          if (active && !result.error && (result.value.pending || result.value.scanning)) {
            timer = setTimeout(update, result.value.scanning ? delay : 600);
            delay = Math.min(1000, delay * 4);
          }
        }
        if (active || !cache.current.has(key)) update();
        return () => { controller.abort(); clearTimeout(timer); };
      }, [key, active, reload]);
      return cache.current.get(key) ?? {};
    }

    function Timeline({ project, browse, cards, open, timeline }) {
      const [kind, pick] = useState("");
      const [limit, more] = useState(5);
      const [status, report] = useState("");
      if (!timeline.value) return h("p", null, timeline.error || "正在关联项目会话…");
      const { sessions, total, failed, pending } = timeline.value;
      const agents = [...new Set(sessions.map(s => s.source))];
      const filtered = sessions.filter(s => !kind || s.source === kind);
      const context = ["# " + projectName(project), ...cards.map(c => (c.completedAt ? "跟进已完成" : categories[c.category].label) + " · " + c.title + " — " + c.detail),
        "近期讨论（未核实）", ...filtered.slice(0, 5).map(s => day(s.at) + " · " + sources[s.source].name + " · " + (s.summary || s.title))].join("\n\n");
      return h("section", { className: "pm-block" },
        h("div", { className: "dpm-row pm-between" }, h("h3", null, "项目时间线"),
          h("small", null, "最近 ", sessions.length, " / ", total, " 个会话", pending ? " · 后台更新 " + pending : "", timeline.error, failed ? " · 读取失败 " + failed : "")),
        h("small", { style: { overflowWrap: "anywhere" } }, project),
        h("div", { className: "dpm-row" }, ["", ...agents].map(id => h("button", { key: id, "aria-pressed": id === kind,
          onClick: () => { pick(id); more(5); } }, id ? h(Source, { id }) : "全部来源"))),
        filtered.slice(0, limit).map(s => h("article", { className: "pm-finding", key: s.id },
          h("div", { className: "dpm-row" }, h("small", null, day(s.at)), h(Source, { id: s.source }),
            h("button", { onClick: () => browse({ id: s.id, project: s.project }) }, s.title.slice(0, 60))),
          s.summary && h("p", null, s.summary),
          s.facts.filter(f => ["决策","进展","待跟进","已验证"].includes(f.kind)).map((f,i) =>
            h("p", { key: i }, h("button", { onClick: () => open({ sessionId: s.id, position: f.position }) }, f.kind, " #", f.position), " ", f.text)))),
        filtered.length > limit && h("button", { onClick: () => more(limit + 5) }, "更早的讨论"),
        h("details", null, h("summary", null, "接续工作 · 预览项目上下文"),
          h("p", { style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, context),
          h("button", { onClick: async () => {
            try { await navigator.clipboard.writeText(context); report("已复制"); }
            catch { report("请选中上文手动复制"); }
          } }, "复制项目上下文"), h("small", { role: "status" }, status)));
    }

    function ProjectBrief({ project, timeline, recap, layers, open, create, act, running }) {
      const [expanded, expand] = useState({});
      const [draft, edit] = useState(null);
      const cards = recap?.cards ?? [];
      const { brief, items, sessions, total } = timeline.value ?? {};
      const busy = !!running || !!recap?.draft || !recap;
      const recorded = new Set(cards.flatMap(c => c.evidence.map(e => JSON.stringify([e.sessionId, e.position]))));
      const done = cards.filter(c => c.category === "followup" && c.completedAt);
      function saved(card) {
        return h("article", { key: card.id, className: "pm-finding dpm-recap-card" },
          h("small", null, card.completedAt ? "已完成 · " + day(card.completedAt) : "已确认 · " + day(card.at)),
          h("p", null, h("b", null, card.title), card.title !== card.detail && "　" + card.detail),
          h("div", { className: "dpm-row" },
            card.category === "followup" && h("button", { disabled: busy, onClick: () =>
              act("recap-complete", { id: card.id, done: !card.completedAt }) }, card.completedAt ? "重新打开" : "标记完成"),
            h(Evidence, { refs: card.evidence, open }),
            h("button", { className: "dpm-remove-card", disabled: busy, onClick: () => {
              if (window.confirm("移除这条已保存的回顾？")) act("recap-remove", { id: card.id });
            } }, "移除")));
      }
      function signal(item) {
        const ref = item.refs[0];
        const key = JSON.stringify([ref.sessionId, ref.position, item.kind, item.text]);
        return h("details", { key, className: "pm-finding" },
          h("summary", null, h("small", null, "待核实 · ", item.refs.length, " 个会话　"),
            item.text.slice(0, 75), item.text.length > 75 && "…"),
          item.text.length > 75 && h("p", null, item.text),
          item.refs.map(r => h("div", { key: r.sessionId, className: "dpm-row" },
            h(Source, { id: r.source }), h("small", null, day(r.at), r.ai ? " · AI 归纳" : " · 用户原话"),
            h("button", { onClick: () => open(r) }, r.title.slice(0, 32), " #", r.position))),
          h("div", { className: "dpm-row" },
            h("button", { disabled: busy, onClick: () => edit({ key, detail: item.text }) }, "加入待跟进"),
            h("button", { onClick: () => create({ id: "", title: item.text.slice(0, 45), detail: item.text,
              category: item.kind === "决策" ? "rule" : "experience", scope: project === "*" ? "" : project, ref }) }, "编辑后存为记忆")),
          draft?.key === key && h("form", { onSubmit: e => {
            e.preventDefault();
            act("recap-track", { ref, detail: draft.detail });
          } },
            h("textarea", { required: true, maxLength: 600, rows: 3, style: { width: "100%" },
              "aria-label": "下一步行动", value: draft.detail, onChange: e => edit({ key, detail: e.target.value }) }),
            h("small", null, "关联首条出处，确认后保存到当前项目。"),
            h("div", { className: "dpm-row" },
              h("button", { disabled: busy || !draft.detail.trim() }, "确认跟进"),
              h("button", { type: "button", onClick: () => edit(null) }, "取消"))));
      }
      const lanes = [["followup", "下一步"], ["question", "待核实问题"], ["progress", "项目进展"], ["decision", "关键决策"]];
      return h("section", { className: "pm-block pm-brief", "aria-label": "项目概况" },
        h("div", { className: "dpm-row pm-between" }, h("h3", null, "项目概况"),
          brief && h("small", null, total, " 个会话 · ", brief.days, " 个活跃日", brief.latest && " · 最近 " + day(brief.latest))),
        brief && h("div", { className: "dpm-row" }, Object.entries(brief.sources).map(([id, count]) =>
          h("span", { key: id }, h(Source, { id }), " ", count))),
        h("small", null, "已确认记录来自项目回顾。", brief && "待核实线索取自最近 " + sessions.length + " 个会话，问题可能已经解决。"),
        h("div", { className: "pm-columns" }, lanes.map(([id, label]) => {
          const confirmed = cards.filter(c => c.category === id && !c.completedAt);
          const signals = (brief?.groups[id] ?? []).map(i => items[i]).filter(item =>
            !item.refs.some(r => recorded.has(JSON.stringify([r.sessionId, r.position]))));
          const count = confirmed.length + signals.length;
          const limit = expanded[id] ? count : 2;
          return h("section", { key: id, className: "pm-block" },
            h("div", { className: "dpm-row pm-between" }, h("h3", null, label), h("small", null, count)),
            !count && h("small", null, timeline.error ? "线索读取失败" : !brief || timeline.value.scanning || timeline.value.pending ? "正在汇总…" : "暂无记录"),
            confirmed.slice(0, limit).map(saved), signals.slice(0, Math.max(0, limit - confirmed.length)).map(signal),
            count > 2 && h("button", { onClick: () => expand({ ...expanded, [id]: !expanded[id] }) },
              expanded[id] ? "收起" : "查看全部 " + count + " 条"));
        })),
        done.length > 0 && h("details", null, h("summary", null, "已完成的跟进 · ", done.length), done.map(saved)),
        layers && h("div", { className: "pm-columns" }, [["workspace", "项目长期记忆"], ["global", "全局长期记忆"]].map(([key, label]) =>
          h("details", { key, className: "pm-finding" }, h("summary", null, label, " · ", layers[key].length),
            !layers[key].length && h("small", null, "可在记忆库设置适用范围。"),
            layers[key].map(c => h("article", { key: c.id }, h("p", null, h("b", null, c.title), "　", c.detail),
              h(Evidence, { refs: c.evidence, open })))))));
    }

    function Recap({ completions, active, scanning, browse, create, version, project, projects, chooseProject, open }) {
      const projectLabel = projectLabels(projects);
      const timeline = useDiscovery(project || null, version, active);
      const completion = completions.get(project) ?? 0;
      const pending = useRequest("recap-get", project && { project, completion });
      const snapshots = useRef(new Map());
      const [override, setOverride] = useState(null);
      const [includeExternal, setIncludeExternal] = useState(false);
      const [running, setRunning] = useState("");
      const [feedback, setFeedback] = useState(null);
      const request = useRef(null);
      useEffect(() => () => request.current?.abort(), []);
      const cached = snapshots.current.get(project);
      const latest = override?.project === project && override.completion === completion ? override.data : pending.value;
      const recap = latest ?? (cached?.completion === completion ? cached.data : undefined);
      useEffect(() => {
        if (!latest) return;
        const cache = snapshots.current;
        cache.delete(project);
        cache.set(project, { completion, data: latest });
        if (cache.size > 10) cache.delete(cache.keys().next().value);
      }, [latest, project, completion]);
      async function act(op, input) {
        const controller = new AbortController();
        request.current = controller;
        setRunning(op);
        setFeedback(null);
        try {
          const result = await call(op, { project, ...input }, controller.signal);
          setOverride({ project, completion, data: { layers: recap.layers, model: recap.model, ...result } });
          if (result.noChanges) setFeedback({ text: result.unreadable
            ? "已读会话没有新内容，另有 " + result.unreadable + " 个会话读取失败。" : "没有新增或变更的消息。" });
          if (op === "recap-track") setFeedback({ text: "已加入下一步。" });
          if (op === "recap-save") setFeedback({ text: "项目回顾已保存。" });
        } catch (error) {
          if (!controller.signal.aborted) setFeedback({ text: error.message, error: true });
        } finally {
          if (request.current === controller) { request.current = null; setRunning(""); }
        }
      }

      return h("section", { className: "dpm-recap", "aria-label": "项目回顾" },
        h("div", { className: "dpm-recap-top dpm-row" },
          h("div", null, h("h2", null, "项目回顾"),
            h("small", null, recap?.updatedAt ? "上次确认 " + day(recap.updatedAt) : "回顾上次做到了哪一步")),
          h("select", { "aria-label": "回顾项目", value: project, disabled: !!running,
            onChange: e => { setFeedback(null); setOverride(null); setIncludeExternal(false); chooseProject(e.target.value); } },
            h("option", { value: "", disabled: true }, "选择项目"),
            projects.map(path => h("option", { key: path, value: path, title: path }, projectLabel(path))))),
        feedback && h("p", { className: feedback.error ? "dpm-error" : "dpm-status",
          role: feedback.error ? "alert" : "status" }, feedback.text),
        latest?.draft && h("button", { className: "pm-notice",
          onClick: e => e.currentTarget.closest(".dpm-recap").querySelector(".dpm-draft")?.scrollIntoView({ block: "start" }) },
          "有 ", latest.draft.proposals.length, " 条回顾草稿尚未计入概况 · 跳到核对区 ↓"),
        active && project && h(ProjectBrief, { key: "brief:" + project, project, timeline, recap, layers: recap?.layers, open, create, act, running: running || !latest }),
        active && project && h(Timeline, { key: "timeline:" + project, project, browse, timeline, open, cards: recap?.cards ?? [] }),
        !scanning && !projects.length && h("div", { className: "dpm-empty" }, "有项目会话后，就可以提炼回顾。导入时可填写项目标签。"),
        pending.error && h("p", { className: "dpm-error", role: "alert" }, pending.error),
        latest && !recap.draft && h("div", { className: "dpm-generate dpm-row" },
          h("div", null,
            h("label", { className: "dpm-row" }, h("input", { type: "checkbox", checked: includeExternal, disabled: !!running,
              onChange: e => setIncludeExternal(e.target.checked) }), "纳入同项目的本机日志和手动导入会话"),
            h("small", null, recap.model ? "选定的原文会送给 DSH 默认模型 " + recap.model : "先在 DSH 设置中选择默认模型"),
            includeExternal && h("small", null, "导入会话需要设置相同项目标签。")),
          h("button", { className: "dpm-primary", disabled: !!running || !recap.model,
            onClick: () => act("recap-generate", { includeExternal }) },
            running === "recap-generate" ? "正在提炼…" : recap.updatedAt ? "提炼新增内容" : "生成回顾"),
          running === "recap-generate" && h("button", { onClick: () => request.current?.abort() }, "取消")),
        latest?.draft && h(Draft, { key: recap.draft.id, draft: recap.draft, cards: recap.cards, open, busy: !!running, action: act }));
    }

    const memoryTypes = {
      experience: { label: "经验", description: "实际用过、以后能借鉴的做法" },
      rule: { label: "规则", description: "长期沿用的偏好和约束" },
      reusable: { label: "可复用", description: "流程、清单、命令和提示词" },
    };

    function memoryMarkdown(cards) {
      const text = ["# " + pluginName + " · 已确认记忆"];
      for (const [id, type] of Object.entries(memoryTypes)) {
        const lines = cards.filter(card => card.category === id).flatMap(card =>
          ["### " + card.title, scopeLabel(card.scope), card.detail, "出处：" + card.evidence.map(ref => (sources[evidenceSource(ref)]?.name || "") + " " + ref.title + " #" + ref.position).join("；")]);
        if (lines.length) text.push("## " + type.label, ...lines);
      }
      return text.join("\n\n") + "\n";
    }

    const hintLabels = {
      remember: "提到要记住",
      correction: "可能有纠正",
      preference: "可能有偏好",
      workflow: "可能有常用流程",
    };

    function Summary({ id, cached, open }) {
      const [preview, show] = useState(false);
      const [confirmed, confirm] = useState("");
      const batch = useRequest("summary-preview", preview && { id });
      const result = useRequest("summary-generate", confirmed && { id, previewId: confirmed });
      const analysis = result.value || cached;
      if (analysis && (!preview || result.value)) return h("section", null,
        h("small", null, "AI 摘要 · ", analysis.model, " · ", analysis.topics.join(" / "),
          analysis.remaining > 0 && " · 未包含 " + analysis.remaining + " 条"),
        analysis.title && h("strong",null,analysis.title),
        h("blockquote", null, analysis.summary),
        !analysis.relations && h("button",{onClick:()=>show(true)},"预览重新提炼实体与属性"),
        !!analysis.relations?.length && h("details",null,
          h("summary",null,"可查询的事实候选 · "+analysis.relations.length),
          analysis.relations.map((r,i)=>h("p",{key:i},
            h("button",{onClick:()=>open(r.position)},"原文 #"+r.position)," ",
            r.state==="past"?"历史 · ":"",r.entity," · ",r.property," → ",r.value))),

        analysis.facts.map((fact, i) => h("p", { key: i },
          h("button", { onClick: () => open(fact.position) }, fact.kind, " #", fact.position), " ", fact.text)));
      if (!preview) return h("button", { onClick: () => show(true) }, "预览 AI 摘要请求");
      return h("section", null,
        h("button", { onClick: () => { show(false); confirm(""); } }, "关闭摘要"),
        (batch.loading || result.loading) && h("p", { role: "status" }, "正在处理…"),
        (batch.error || result.error) && h("p", { role: "alert" }, batch.error || result.error),
        batch.value && h("details", { open: true },
          h("summary", null, (batch.value.incremental ? "只发送新增摘录给 " : "发送给 ") + batch.value.model + " · 约 " + batch.value.tokens + " tokens · 未包含 " + batch.value.remaining + " 条"),
          batch.value.messages.map(m => h("p", { key: m.position }, m.role, " #", m.position, " · ", m.text)),
          h("button", { disabled: !!confirmed, onClick: () => confirm(batch.value.previewId) }, "确认发送并保存摘要")));
    }

    function Context({ citation, close }) {
      const dialog = useRef(null);
      useEffect(() => { dialog.current.showModal(); }, []);
      const result = useRequest("open-context", { id: citation.sessionId, position: citation.position });
      const rows = result.value?.rows ?? [];
      const index = rows.findIndex(row => row.position === citation.position);
      useEffect(()=>{
        if(index>=0) {
          const hit=dialog.current.querySelector("[data-hit=true]");
          (hit?.querySelector("mark")||hit)?.scrollIntoView({block:"center"});
        }
      },[index]);
      return h("dialog", { className: "dpm-dialog", ref: dialog, onClose: close, "aria-label": "出处上下文" },
        h("button", { onClick: close }, "返回"),
        h("h2", null, result.value?.title || citation.title || "原文"),
        result.loading ? "读取中…" : result.error || (index < 0 ? "原消息已不可用" :
          rows.slice(Math.max(0, index - 2), index + 3).map(row =>
            h("section", { key: row.position, className: "dpm-message", "data-hit": row.position === citation.position },
              h("strong", null, row.role === "user" ? "你" : "助手", " #", row.position),
              h("div", { className: "dpm-message-text" },
                h(Highlight,{text:row.text,query:citation.highlight}),row.clipped && "…")))));
    }

    function SessionOverview({ info, open, id }) {
      if (!info?.outline.length && !info?.contextSummaries.length) return null;
      const checkpoints = info.contextSummaries;
      return h("section", { className: "dpm-session-overview", "aria-label": "会话摘要" },
        h("h3", null, "会话摘要"),
        info.related?.length > 0 && h("details", null,
          h("summary", null, "相关记忆 · " + info.related.length),
          info.related.map(card => h("p", { key: card.id }, h("strong", null, card.title), "　", card.detail))),
        id && h(Summary, { key: id, id, cached: info.analysis, open }),
        info.turns?.length > 0 && h("details", null, h("summary", null, "后续提问 · 最近 " + info.turns.length + " 条"),
          info.turns.map(turn => h("div", { key: turn.position },
            h("button", { onClick: () => open(turn.position) }, "#" + turn.position + " " + turn.text)))),
        checkpoints.length > 0 ? h(React.Fragment, null,
          h("small", null, "由原 Agent 生成的上下文摘要"),
          [...checkpoints].reverse().map((item, index) => h("details", { key: index, open: index === 0 },
            h("summary", null, item.at ? "上下文摘要 · " + day(item.at) : "上下文摘要 " + (checkpoints.length - index)),
            h("blockquote", null, item.text, item.clipped && " …")))) :
          h("small", null, "本地摘录 · 从原会话取首个请求和最后一条回复"),
        info.outline.map(part => h("div", { className: "dpm-overview-part", key: part.label },
          h("strong", null, part.label),
          h("blockquote", null, part.text, part.clipped && " …"),
          open && h("button", { onClick: () => open(part.position) }, "查看原话"))));
    }

    function MemoryPreparation({ counts, target, running, onGenerate, onCancel, open, version }) {
      const [source, setSource] = useState("");
      const [offset, setOffset] = useState(0);
      const [focused, setFocused] = useState("");
      const [selected, setSelected] = useState([]);
      const [confirmIds, setConfirmIds] = useState(null);
      const [includeExternal, setIncludeExternal] = useState(false);
      const listing = useRequest("memory-candidates", { source, offset, sessionId: target?.id, version });
      const rows = listing.value?.rows ?? [];
      const active = rows.find(row => row.id === focused) ?? rows[0];
      const overview = useRequest("session-overview", !confirmIds && active && { id: active.id, version });
      const preview = useRequest("memory-preview", confirmIds && { sessionIds: confirmIds, version });
      const batch = preview.value;
      useEffect(() => { setIncludeExternal(false); }, [batch?.previewId]);

      function changeSource(value) {
        setSource(value); setOffset(0); setFocused(""); setSelected([]);
      }

      if (confirmIds) return h("section", { className: "dpm-batch" },
        h("div", { className: "dpm-candidate-toolbar dpm-row" },
          h("h3", null, "确认本批原文"),
          h("button", { onClick: () => setConfirmIds(null), disabled: !!running }, "返回选择 session")),
        preview.loading && h("p", { role: "status" }, "正在准备本批摘录…"),
        preview.error && h("p", { role: "alert", className: "dpm-error" }, preview.error),
        batch && h(React.Fragment, null,
          h("p", { className: "dpm-batch-scope" }, batch.groups.length, " 个 session · ", batch.scanned, " 条用户消息",
            batch.remaining ? " · 还有 " + batch.remaining + " 条留待下一批" : "",
            batch.unreadable ? " · " + batch.unreadable + " 个读取失败" : ""),
          !batch.scanned && h("p", null, "所选 session 没有尚未处理的用户消息。"),
          batch.groups.map(group => h("details", { className: "dpm-batch-group", key: group.id, open: batch.groups.length === 1 },
            h("summary", null, group.title, " · ", sources[group.source].name, " · ", group.messages.length, " 条"),
            group.messages.map(message => h("div", { key: message.position, className: "dpm-batch-quote" },
              h("button", { onClick: () => open({ sessionId: group.id, position: message.position }) }, "你的原话 · #" + message.position),
              h("blockquote", null, message.excerpt))))),
          batch.related?.length > 0 && h("details", null,
            h("summary", null, "将同时发送的相关记忆 · " + batch.related.length),
            batch.related.map(card => h("p", { key: card.id }, card.title, " · ", card.detail))),
          h("div", { className: "dpm-prepare dpm-confirm-box" },
            h("p", null, batch.model ? "确认后，将按上面的范围调用 DSH 默认模型 " + batch.model + "。只附带上方列出的相关记忆用于判断更新。" :
              "请先在 DSH 设置中选择默认模型。"),
            batch.external && h("label", { className: "dpm-row" }, h("input", {
              type: "checkbox", checked: includeExternal, disabled: !!running, onChange: event => setIncludeExternal(event.target.checked),
            }), "允许将所选本机或导入会话的用户原话发给本次模型"),
            h("div", { className: "dpm-row" },
              h("button", { className: "dpm-primary", disabled: !!running || !batch.model || !batch.scanned || batch.external && !includeExternal,
                onClick: () => onGenerate({ sessionIds: confirmIds, previewId: batch.previewId, includeExternal }),
              }, running ? "正在提炼…" : "确认并提炼"),
              running && h("button", { onClick: onCancel }, "取消提炼")))));

      return h("section", { className: "dpm-candidates", "aria-label": "待提炼 session" },
        h("div", { className: "dpm-candidate-toolbar dpm-row" },
          target ? h("strong", null, target.title) :
            h("select", { value: source, "aria-label": "筛选 session 来源", onChange: event => changeSource(event.target.value) },
              h("option", { value: "" }, "所有来源"),
              Object.entries(sources).filter(([key]) => counts[key]).map(([key, info]) =>
                h("option", { key, value: key }, info.name + "（" + counts[key] + "）"))),
          h("small", { role: "status" }, "已选 ", selected.length, " 个 session"),
          h("button", { className: "dpm-primary", disabled: !selected.length, onClick: () => setConfirmIds(selected) }, "预览所选原文")),
        h("p", { className: "dpm-batch-scope" }, "点 session 查看摘要；关键词提示帮你从原话里找线索。"),
        listing.error && h("p", { role: "alert", className: "dpm-error" }, listing.error),
        h("div", { className: "dpm-candidate-grid" },
          h("div", { className: "dpm-candidate-list", "aria-label": "Session 清单" },
            listing.loading && h("p", { role: "status" }, "正在读取本地 session…"),
            !listing.loading && !listing.error && !rows.length && h("p", null, "没有找到 session。"),
            rows.map(row => h("div", { key: row.id, className: "dpm-candidate-row", "data-current": active?.id === row.id },
              h("input", { type: "checkbox", "aria-label": "选择 " + row.title, checked: selected.includes(row.id),
                disabled: !row.pending || selected.length >= 20 && !selected.includes(row.id), onChange: event => {
                  const checked = event.target.checked;
                  setSelected(current => checked ? [...current, row.id] : current.filter(id => id !== row.id));
                } }),
              h("button", { "aria-pressed": active?.id === row.id, onClick: () => setFocused(row.id) },
                h("strong", null, row.title),
                h("span", { className: "dpm-row dpm-meta" },
                  h(Source, { id: row.source }), h("time", null, day(row.at)),
                  row.unavailable ? "读取失败" : row.pending ? row.pending + " 条用户消息待处理" : "没有新指令",
                  row.hasContext && h("span", null, "有上下文摘要")),
                row.hints?.length > 0 && h("small", null, row.hints.slice(0, 2).map(key => hintLabels[key]).join(" · "))))),
            h(Pager, { offset, total: listing.value?.total ?? 0, move: next => { setFocused(""); setOffset(next); } })),
          active && h("div", { className: "dpm-candidate-preview" },
            h("h3", null, active.title),
            h("div", { className: "dpm-row dpm-meta" }, h(Source, { id: active.source }), h("time", null, day(active.at)),
              overview.value && h("span", null, overview.value.messages, " 条对话消息")),
            overview.loading && h("p", { role: "status" }, "正在读取摘要…"),
            overview.error && h("p", { role: "alert", className: "dpm-error" }, overview.error),
            overview.value && h(SessionOverview, { info: overview.value, open: position => open({ sessionId: active.id, position }) }),
            h("section", { className: "dpm-instruction-preview", "aria-label": "你的指令摘录" },
              h("h3", null, "你的指令摘录"),
              active.samples?.length ? active.samples.map(sample => h("div", { key: sample.position, className: "dpm-batch-quote" },
                h("button", { onClick: () => open({ sessionId: active.id, position: sample.position }) }, "你的原话 · #" + sample.position),
                sample.hints.length > 0 && h("small", null, " " + sample.hints.map(key => hintLabels[key]).join(" · ")),
                h("blockquote", null, sample.excerpt))) : h("p", null, "这个 session 暂无待处理的用户指令。")))));
    }

    function Automation({ settings, update, refresh }) {
      const [chosen, choose] = useState(settings.sources);
      const [problem, report] = useState("");
      const [busy, wait] = useState(false);
      async function save(list) {
        if (list.length && !window.confirm("允许自动发送以下来源的用户与助手消息摘录给 " +
          settings.provider + " / " + settings.model + "？可能产生费用。\n" + list.map(id => sources[id].name).join("、"))) return;
        wait(true); report("");
        try {
          const result = await call("auto-settings", { sources: list, provider: settings.provider, model: settings.model });
          choose(result.sources); update(result);
        } catch (error) { report(error.message); }
        finally { wait(false); }
      }
      return h("section", { className: "pm-block" },
        h("h3", null, "自动分析 · ", settings.paused ? "模型变化，已暂停" : settings.sources.length ? "已启用" : "已关闭"),
        h("small", null, settings.model ? settings.provider + " / " + settings.model : "请先配置默认模型"),
        h("p", null, "概览或智能发现可见时，每分钟从授权来源最近 10 个会话中分析至多 1 个。会自动发送双方摘录，包含对应来源的本机与导入记录。结果保存在本地，需人工确认才能存为记忆。"),
        h("div", { className: "dpm-row" }, Object.entries(sources).map(([key, source]) =>
          h("label", { key }, h("input", { type: "checkbox", checked: chosen.includes(key), disabled: busy,
            onChange: e => choose(e.target.checked ? [...chosen, key] : chosen.filter(k => k !== key)) }), source.name))),
        h("div", { className: "dpm-row" },
          h("button", { disabled: busy || !chosen.length || !settings.model, onClick: () => save(chosen) }, "确认授权"),
          settings.sources.length > 0 && h("button", { disabled: busy, onClick: () => save([]) }, "停止自动分析")),
        h("button", { disabled: busy || (!settings.cached && !settings.synthesized && !settings.distilled), onClick: async () => {
          if (!window.confirm("停止自动分析并清空指令分类、所有 AI 摘要与跨会话归纳？个人偏好及其修订历史也会清空。已确认记忆和原始会话将保留。")) return;
          wait(true);
          try { update(await call("clear-analyses")); choose([]); refresh(); }
          catch (error) { report(error.message); }
          finally { wait(false); }
        } }, "清空 AI 缓存（指令 "+(settings.classified||0)+" · 搜索摘要 " + (settings.distilled||0) + " · 摘要 " + settings.cached + " · 归纳 " + (settings.synthesized||0) + "）"),
        problem && h("p", {role:"alert"}, problem));
    }

    function Storage({ refresh }) {
      const [info, update] = useState(null);
      const [busy, running] = useState(false);
      const [message, report] = useState("");
      useEffect(() => {
        const controller = new AbortController();
        let timer;
        async function check() {
          try {
            const value = await call("index-status", {}, controller.signal);
            if (controller.signal.aborted) return;
            update(value);
            if (value.pending || value.scan?.active) timer = setTimeout(check, 1000);
          } catch (error) { if (!controller.signal.aborted) report(error.message); }
        }
        if (!busy) check();
        return () => { controller.abort(); clearTimeout(timer); };
      }, [busy]);
      async function rebuild() {
        running(true); report("");
        try { update(await call("index-rebuild")); refresh(); }
        catch (error) { report(error.message); }
        finally { running(false); }
      }
      return h("section", { className: "pm-block", style: { overflowWrap: "anywhere" } },
        h("h2", null, "本机数据与索引"),
        info && h(React.Fragment, null,
          h("p", null, "原始会话 · DSH 和本机日志保留在来源目录，另有 ", info.imported, " 个手动导入会话。"),
          h("p", null, "中间数据 · ", info.entries, " 条索引记录，", info.analyses, " 份 AI 摘要。"),
          h("small", null, info.path || "当前仅使用内存索引，重启后重新生成。"),
          h("p", null, "已沉淀 · ", info.memories, " 条个人记忆，", info.archived, " 条归档，", info.projects, " 个项目回顾。"),
          h("small", null, "宿主数据目录 ", info.root, " · 导入、摘要、记忆和笔记由 DSH 保存。"),
          h("p", { role: "status" }, busy || info.scan?.active ? "正在扫描本机日志…" : info.pending ? "后台更新中，剩余 " + info.pending : "索引任务已结束",
            info.failed ? " · 失败 " + info.failed : ""),
          info.scan && h("p", null, info.scan.error || ("已检查 " + (info.scan.checked ?? 0) + " 个文件 · 解析 " +
            (info.scan.parsed ?? 0) + " 个 · 复用 " + ((info.scan.checked ?? 0) - (info.scan.parsed ?? 0)) +
            " 个" + (info.scan.failed ? " · 无法读取 " + info.scan.failed + " 项" : ""))),
          h("button", { disabled: busy || info.scan?.active || !!info.pending, onClick: rebuild }, "重建本机索引"),
          h("small", null, " 重新读取会话，不调用模型，保留原文、AI 摘要和记忆。")),
        message && h("p", { role: "alert" }, message));
    }

    function Backup({ restored }) {
      const [busy, setBusy] = useState(false);
      const [message, report] = useState("");
      async function run(file, knowledge = false) {
        setBusy(true); report("");
        try {
          if (!file) {
            const data = await call("backup", { knowledge });
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
            link.download = (knowledge ? "personal-knowledge-" : "personal-memory-") + Date.now() + ".json";
            link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1500);
            return;
          }
          const input = JSON.parse(await file.text());
          const info = await call("restore-preview", { file: input });
          if (!window.confirm(info.partial ? "将替换记忆、草稿、项目回顾和收藏笔记，恢复 " + info.memories + " 条记忆、" + info.archived + " 条归档、" +
            info.projects + " 个项目回顾、" + info.notes + " 条收藏或笔记。保留会话和分析设置，关闭记忆召回授权。" :
            "将覆盖当前插件全部数据，导入 " + info.memories + " 条记忆、" + info.archived + " 条归档、" + info.sessions +
            " 个导入会话和 " + info.projects + " 份项目回顾，并关闭 AI 检索与自动分析授权。请确认已备份当前数据。")) return;
          await call("restore", { file: input, revision: info.revision });
          restored();
        } catch (error) { report(error.message); }
        finally { setBusy(false); }
      }
      return h("section", null, h("h2", null, "备份与恢复"),
        h("p", null, "JSON 包含导入的对话、笔记、记忆、版本、草稿和项目回顾。不包含 DSH 原生会话和自动识别的本机日志。文件未加密，请妥善保管。"),
        h("button", { disabled: busy, onClick: () => run() }, "下载完整备份"),
        h("button", { disabled: busy, onClick: () => run(null, true) }, "仅备份记忆与笔记"),
        h("p", null, "精简备份含记忆、归档、复核时间、版本、组合、草稿、项目回顾、收藏、笔记和引用摘录，不含完整会话及 AI 摘要。"),
        h("label", null, " 恢复备份 ", h("input", { type: "file", accept: ".json", disabled: busy,
          onChange: e => { const file = e.target.files[0]; e.target.value = ""; if (file) run(file); } })),
        message && h("p", { role: "alert" }, message));
    }

    function Semantic({ cards, selected, select, version }) {
      const [query, type] = useState("");
      const [project, pick] = useState("");
      const [input, preview] = useState(null);
      const [confirmed, confirm] = useState(null);
      const batch = useRequest("semantic-preview", input);
      const result = useRequest("semantic-search", confirmed);
      function clear() { preview(null); confirm(null); }
      useEffect(clear, [version]);
      return h("details", { className: "pm-finding" },
        h("summary", null, "按意图查找记忆 · AI 语义检索"),
        h("form", { className: "dpm-row", onSubmit: e => { e.preventDefault(); confirm(null); preview({query, project, version}); } },
          h("input", { required: true, maxLength: 240, placeholder: "描述你要做的事", value: query,
            onChange: e => { clear(); type(e.target.value); } }),
          h("select", { value: project, "aria-label": "检索工作区", onChange: e => { clear(); pick(e.target.value); } },
            h("option", { value: "" }, "仅全局"),
            [...new Set(cards.map(c => c.scope).filter(s => s && s !== "*"))].map(s => h("option", { key:s, value:s }, "全局 + " + s))),
          h("button", { disabled: !query.trim() || result.loading }, "预览检索范围")),
        (batch.loading || result.loading) && h("p", {role:"status"}, "处理中…"),
        (batch.error || result.error) && h("p", {role:"alert"}, batch.error || result.error),
        result.value ? h("div", null, "匹配 " + result.value.length + " 条 · 勾选加入组合",
          result.value.map(id => cards.find(c => c.id === id)).filter(Boolean).map(c => h("label", { className:"dpm-row", key:c.id },
            h("input", {type:"checkbox", checked:selected.includes(c.id), onChange:e =>
              select(e.target.checked ? [...selected,c.id] : selected.filter(id => id !== c.id))}), c.title, " · ", c.detail))) :
          batch.value && h("div", null,
            h("p", null, "将发送查询和 " + batch.value.ids.length + " / " + batch.value.total + " 条候选记忆给 " + batch.value.model + "。仅自己可见的记忆已排除。"),
            batch.value.payload.candidates.map(c => h("p", {key:c.number}, c.title, " · ", c.detail)),
            h("button", {disabled: !batch.value.ids.length || !!confirmed, onClick: () =>
              confirm({...input, previewId:batch.value.previewId})}, "确认发送并检索")));
    }

    function MemoryCompare({ memory, version, open, edit, action, running }) {
      const [active, show] = useState(false);
      const [draft, preview] = useState(null);
      const [offset, move] = useState(0);
      const request = useRequest("memory-compare", active && { version, offset });
      const byId = new Map(memory.cards.map(c => [c.id, c]));
      const pairs = request.value?.pairs ?? [];
      return h("section", { className: "pm-block pm-compare" },
        h("div", { className: "dpm-row pm-between" },
          h("h3", null, "相似记忆与规则冲突"),
          h("button", { "aria-expanded": active, onClick: () => { show(!active); preview(null); } },
            active ? "收起对照" : "本地对照")),
        active && h(React.Fragment, null,
          h("small", null, "按正文用词和否定表达筛选，可能误判。请核对适用范围和出处。不会发送给模型。"),
          request.loading && h("small", { role: "status" }, "正在对照记忆…"),
          request.error && h("small", { role: "alert" }, request.error),
          request.value && h("small", null, request.value.total ? "找到 " + request.value.total + " 组" : "暂未找到需要对照的记忆。"),
          request.value && h(Pager, { offset: request.value.offset, total: request.value.total,
            move: next => { preview(null); move(next); } }),
          memory.draft && h("small", null, "先处理记忆草稿，再合并。"),
          pairs.map(pair => {
            const cards = pair.ids.map(id => byId.get(id));
            if (cards.some(c => !c)) return null;
            const [keep, other] = cards;
            return h("details", { className: "pm-finding", key: pair.revision },
              h("summary", null, h("strong", null, pair.kind), "　", keep.title, " / ", other.title),
              h("p", null, pair.reason),
              h("div", { className: "pm-columns" }, cards.map(card =>
                h("article", { className: "pm-block", key: card.id },
                  h("small", null, memoryTypes[card.category].label, " · ", scopeLabel(card.scope)),
                  h("b", null, card.title), h("p", null, card.detail),
                  h(Evidence, { refs: card.evidence, open }),
                  h("button", { disabled: running || !!memory.draft, onClick: () => {
                    show(false); preview(null);
                    edit({ id: card.id, title: card.title, detail: card.detail, category: card.category,
                      scope: card.scope, revision: memory.reviews[card.id].revision });
                  } }, "编辑此条")))),
              pair.kind === "相似记忆" && (draft?.revision === pair.revision ?
                h("form", { className: "dpm-memory-edit", onSubmit: e => {
                  e.preventDefault();
                  if (window.confirm("合并为一条记忆？两条原记录将进入历史版本，组合引用将指向合并结果。"))
                    action("memory-merge", draft);
                } },
                  h("small", null, "保留第一条的类别和适用范围，合并双方出处和组合。请核对最终内容。"),
                  h("input", { required: true, maxLength: 120, "aria-label": "合并标题", value: draft.title,
                    onChange: e => preview({ ...draft, title: e.target.value }) }),
                  h("textarea", { required: true, maxLength: 600, rows: 4, "aria-label": "合并正文", value: draft.detail,
                    onChange: e => preview({ ...draft, detail: e.target.value }) }),
                  h("div", { className: "dpm-row" },
                    h("button", { disabled: running || !!memory.draft, className: "dpm-primary" }, "确认合并"),
                    h("button", { type: "button", onClick: () => preview(null) }, "取消"))) :
                h("button", { disabled: running || !!memory.draft, onClick: () =>
                  preview({ ids: pair.ids, revision: pair.revision, title: keep.title, detail: keep.detail }) }, "预览合并")));
          })));
    }

    function Memory({ output, extracting, navigate, seed, clearSeed, version, counts, target, clearTarget, open, changed }) {
      const pending = useRequest("memory-get", { version });
      const [current, setCurrent] = useState(null);
      const setMode = mode => navigate(mode === "library" ? "memory" : "extract");
      const [category, setCategory] = useState("");
      const [visible, setVisible] = useState(12);
      const [query, setQuery] = useState("");
      const [editing, setEditing] = useState(null);
      const [running, setRunning] = useState("");
      const [status, setStatus] = useState("");
      const [problem, setProblem] = useState("");
      const request = useRef(null);
      useEffect(() => () => request.current?.abort(), []);
      useEffect(() => {
        if (seed) { setCategory(""); setQuery(""); setVisible(12); setEditing(seed); clearSeed(); closePrepare(); }
      }, [seed]);
      useEffect(() => { if (pending.value) setCurrent(null); }, [pending.value]);
      const memory = current ?? pending.value;
      const cards = memory?.cards ?? [];
      const [selection, select] = useState([]);
      const [name, rename] = useState("");
      const selected = cards.filter(card => selection.includes(card.id));
      const bundles = memory?.bundles ?? [];
      const due = cards.filter(card => memory.reviews?.[card.id]?.needsReview);
      const shown = (category === "due" ? due : cards).filter(card => (!category || category === "due" || card.category === category) &&
        (card.title + " " + card.detail).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
      // Keep the requested editor visible even when the card is on a later page.
      const page = editing ? [editing, ...shown.filter(c => c.id !== editing.id).slice(0, visible)] : shown.slice(0, visible);
      const view = extracting ? memory?.draft ? "review" : "prepare" : "library";
      const modelName = memory?.model;

      async function act(op, input) {
        const controller = new AbortController();
        request.current = controller; setRunning(op); setProblem(""); setStatus("");
        try {
          const result = await call(op.replace("recap-", "memory-"), input, controller.signal);
          setCurrent({ allowRecall: memory?.allowRecall, model: modelName, ...result });
          if (op === "memory-generate" && result.draft) {
            clearTarget(); setMode("review");
          } else if (result.noChanges) {
            setStatus(result.unreadable ? "没有新消息，另有 " + result.unreadable + " 个会话读取失败。" : "所选范围没有新的消息。");
          } else if (op === "recap-save" || op === "recap-discard") {
            setMode("library"); clearTarget();
            if (op === "recap-save") setStatus(result.draft ? "还有 " + result.draft.proposals.length + " 条草稿待审核。" : "这批整理已完成。");
          }
          if (op === "memory-review") {
            setStatus({ archive: "已归档，停止检索和推荐。", restore: "已恢复至原适用范围。",
              confirm: "已确认，90 天后复核。", later: "已推迟 7 天。" }[input.action]);
            if (input.action === "archive") select(selection.filter(id => id !== input.id));
          }
          if (op === "memory-merge") {
            select([...new Set(selection.map(id => id === input.ids[1] ? input.ids[0] : id))]);
            setCategory(""); setQuery(""); setStatus("已合并，原记录可在历史版本查看。");
          }
          if (op === "memory-bundle") setStatus(input.remove ? "组合已删除。" : "组合已保存。");
          if (op === "memory-create") { setCategory(""); setQuery(""); setStatus("记忆已保存。"); }
          if (op === "memory-edit" || op === "memory-create") setEditing(null);
          if (op !== "memory-generate" || result.draft) changed();
        } catch (error) {
          if (!controller.signal.aborted) setProblem(error.message);
        } finally {
          if (request.current === controller) { request.current = null; setRunning(""); }
        }
      }

      function closePrepare() {
        clearTarget(); setMode("library"); setProblem(""); setStatus("");
      }

      function exportCards(rows = cards) {
        const url = URL.createObjectURL(new Blob([memoryMarkdown(rows)], { type: "text/markdown;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url; link.download = "personal-memory.md";
        document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }

      return h("section", { className: "dpm-memory" },
        h("div", { className: "dpm-memory-head dpm-row" },
          h("h2", null, view === "review" ? "审核提炼结果" : view === "prepare" ? "提炼会话" : "已沉淀的记忆"),
          h("div", { className: "dpm-row" },
            view === "library" && h("button", { disabled: !memory || !!running || !!editing,
              onClick: () => setEditing({ id: "", title: "", detail: "", category: memoryTypes[category] ? category : "experience" }) }, "新建记忆"),
            view === "library" && h("label", { className: "dpm-row" },
              h("input", { type: "checkbox", disabled: !memory || !!running, checked: !!memory?.allowRecall,
                onChange: e => act("memory-permission", { enabled: e.target.checked }) }), "允许 AI 检索已确认记忆"),
            view === "library" && cards.length > 0 && h("details", { className: "dpm-more" },
              h("summary", { "aria-label": "记忆库操作" }, "更多"),
              h("div", null, h("button", { onClick: event => {
                event.currentTarget.closest("details").open = false; exportCards();
              } }, "导出 Markdown"))),
            view === "library" && h("button", { className: "dpm-primary", disabled: !memory,
              onClick: () => setMode(memory?.draft ? "review" : "prepare") },
              memory?.draft ? "审核草稿" : "提炼会话"),
            view !== "library" && h("button", { onClick: closePrepare, disabled: !!running }, "返回记忆"))),
        (problem || pending.error) && h("p", { className: "dpm-error", role: "alert" }, problem || pending.error),
        status && h("p", { className: "dpm-status", role: "status" }, status),
        view === "prepare" && h(MemoryPreparation, { key: target?.id ?? "", counts, target, running, version, open,
          onGenerate: input => act("memory-generate", input), onCancel: () => request.current?.abort() }),
        view === "review" && memory?.draft && h(Draft, { key: memory.draft.id, draft: memory.draft, cards, open,
          busy: !!running, action: act, types: memoryTypes, personal: true }),
        view === "library" && !!memory?.archived?.length && h("details", { className: "pm-block" },
          h("summary", null, "已归档 · " + memory.archived.length),
          h("p", null, "归档记忆不参与 AI 检索、推荐和组合。恢复后沿用原范围，需重新加入组合。"),
          memory.archived.map(card => h("article", { key: card.id, className: "pm-finding" },
            h("b", null, card.title), h("small", null, "　", scopeLabel(card.scope), " · ", day(card.archivedAt)),
            h("p", null, card.detail), h(Evidence, { refs: card.evidence, open }),
            h("button", { disabled: !!running, onClick: () => {
              if (window.confirm("恢复这条记忆到原适用范围（" + scopeLabel(card.scope) + "）？恢复后会按现有授权参与检索。"))
                act("memory-review", { id: card.id, revision: memory.archiveRevisions[card.id], action: "restore" });
            } }, "恢复记忆")))),
        view === "library" && !!memory?.history?.length && h("details", null,
          h("summary", null, "历史版本与已删除记忆 · " + memory.history.length),
          memory.history.map(({ card, savedAt }, i) => h("details", { key: i },
            h("summary", null, card.title, " · ", savedAt),
            h("p", null, scopeLabel(card.scope), " · ", card.detail),
            h("button", { disabled: !!running || !!memory.draft, onClick: () => {
              if (window.confirm("恢复该版本及其适用范围？")) act("memory-rollback", { id: card.id, savedAt });
            } }, "恢复此版本")))),
        view === "library" && h("div", { className: "dpm-memory-grid" },
          h("nav", { className: "dpm-memory-types", "aria-label": "记忆分类" },
            h("button", { "aria-pressed": !category, onClick: () => { setCategory(""); setVisible(12); } }, "全部", h("small", null, cards.length)),
            h("button", { "aria-pressed": category === "due", onClick: () => { setCategory("due"); setVisible(12); } },
              "待复核", h("small", null, due.length)),
            ...Object.entries(memoryTypes).map(([key, type]) => h("button", {
              key, "aria-pressed": category === key, title: type.description, onClick: () => { setCategory(key); setVisible(12); },
            }, type.label, h("small", null, cards.filter(card => card.category === key).length)))),
          h("div", { className: "dpm-memory-list" },
            cards.length > 1 && !editing && h(MemoryCompare, { memory, version, open, running: !!running, action: act,
              edit: row => { setCategory(""); setQuery(""); setEditing(row); } }),
            cards.length > 0 && h(Semantic, { cards, selected: selection, select, version }),
            selected.length > 1 && h(Synthesis,{mode:"conflicts",cards:selected,open,output}),
            selected.length > 0 && h("details", null, h("summary", null, "上下文预览 · " + selected.length + " 条"),
              selected.map(c => h("p", {key:c.id}, h("strong", null, c.title), " · ", scopeLabel(c.scope), "　", c.detail))),
            bundles.length > 0 && h("div", { className: "dpm-row" }, "记忆组合",
              bundles.map(bundle => h("button", { key: bundle.name, onClick: () => {
                select(bundle.ids); rename(bundle.name);
              } }, bundle.name, " · ", bundle.ids.length))),
            cards.length > 0 && h("div", { className: "dpm-row" },
              h("button", { onClick: () => select(shown.map(card => card.id)) }, "全选筛选结果"),
              !!selected.length && h(React.Fragment, null,
                h("button", { onClick: () => { select([]); rename(""); } }, "清空选择（" + selected.length + "）"),
                h("button", { onClick: async () => {
                  try {
                    await navigator.clipboard.writeText(selected.map(card => "## " + card.title + " · " +
                      scopeLabel(card.scope) + "\n" + card.detail).join("\n\n"));
                    setStatus("已复制 " + selected.length + " 条记忆。");
                  } catch { setProblem("无法访问剪贴板。"); }
                } }, "复制所选"),
                h("button", { onClick: () => exportCards(selected) }, "导出所选"),
                h("input", { value: name, placeholder: "组合名称", maxLength: 60, "aria-label": "组合名称",
                  onChange: e => rename(e.target.value) }),
                h("button", { disabled: !name.trim() || !!running, onClick: () => {
                  if (!bundles.some(b => b.name === name.trim()) || window.confirm("更新同名组合？"))
                    act("memory-bundle", { bundle: { name, ids: selected.map(card => card.id) } });
                } }, "保存组合"),
                bundles.some(b => b.name === name.trim()) && h("button", { disabled: !!running, onClick: () => {
                  if (window.confirm("只删除组合，保留记忆？")) act("memory-bundle", {
                    bundle: bundles.find(b => b.name === name.trim()), remove: true });
                } }, "删除组合"))),
            cards.length > 0 && h("input", { className: "dpm-memory-search", type: "search", value: query,
              "aria-label": "搜索已保存记忆", placeholder: "搜索标题或正文", onChange: e => { setQuery(e.target.value); setVisible(12); } }),
            page.map(card => h("article", { key: card.id, className: "dpm-memory-card" },
              editing?.id === card.id ? h("form", { className: "dpm-memory-edit", onSubmit: event => {
                event.preventDefault(); act(editing.id ? "memory-edit" : "memory-create", { item: editing, ref: editing.ref, refs: editing.refs });
              } },
                h(Scope, { value: editing.scope, change: scope => setEditing({ ...editing, scope }) }),
                editing.fromQA && h("small",null,"标题可用于本地查询。仅自己可见的记录只在记忆库展示，选择全局或指定工作区后可从历史问答查询。"),
                editing.refs?.length > 1 && h("small", null, "保存时将核对并引用 " + editing.refs.length + " 个会话。默认仅自己可见。"),
                editing.ref && h("small", null, "来源 · " + editing.title + (editing.clipped ? "（已截取前 600 字，请核对）" : "")),
                h("select", { value: editing.category, "aria-label": "记忆类别", onChange: e => setEditing({ ...editing, category: e.target.value }) },
                  Object.entries(memoryTypes).map(([key, type]) => h("option", { key, value: key }, type.label))),
                h("input", { value: editing.title, "aria-label": "记忆标题", required: true, maxLength: 120,
                  onChange: e => setEditing({ ...editing, title: e.target.value }) }),
                h("textarea", { value: editing.detail, "aria-label": "记忆正文", required: true, rows: 4, maxLength: 600,
                  onChange: e => setEditing({ ...editing, detail: e.target.value }) }),
                h("div", { className: "dpm-row" }, h("button", { className: "dpm-primary", disabled: !!running }, "保存"),
                  h("button", { type: "button", onClick: () => setEditing(null) }, "取消"))) :
              h(React.Fragment, null,
                h("div", { className: "dpm-row dpm-memory-card-head" },
                  h("input", { type: "checkbox", "aria-label": "选择 " + card.title, checked: selection.includes(card.id),
                    onChange: e => select(e.target.checked ? [...selection, card.id] : selection.filter(id => id !== card.id)) }),
                  h("span", { className: "dpm-memory-kind", "data-kind": card.category }, memoryTypes[card.category].label),
                  h("small", null, scopeLabel(card.scope)),
                  card.at && h("time", { className: "dpm-card-date", dateTime: card.at }, day(card.at))),
                h("h3", null, card.title), h("p", null, card.detail),
                memory.reviews?.[card.id] && h("div", { className: "dpm-row" },
                  h("small", null, memory.reviews[card.id].needsReview ? "待复核" :
                    "下次复核 " + day(memory.reviews[card.id].due)),
                  memory.reviews[card.id].needsReview && !memory.draft?.proposals.some(p => p.replace === card.id) &&
                    ["confirm", "later"].map(action => h("button", { key: action, disabled: !!running,
                      onClick: () => act("memory-review", { id: card.id, revision: memory.reviews[card.id].revision, action }) },
                    action === "confirm" ? "仍然适用" : "7 天后提醒"))),
                h("div", { className: "dpm-memory-card-actions dpm-row" },
                  h(Evidence, { refs: card.evidence, open }),
                  h("button", { onClick: async () => {
                    try { await navigator.clipboard.writeText(card.title + "\n\n" + card.detail); setStatus("已复制记忆。"); }
                    catch { setProblem("无法访问剪贴板。"); }
                  } }, "复制"),
                  !memory.draft?.proposals.some(p => p.replace === card.id) && h("details", { className: "dpm-more" },
                    h("summary", { "aria-label": "记忆操作" }, "更多"),
                    h("div",{className:"dpm-row"},["SOP","检查清单","提示词","技术方案","Skill"].map(type =>
                      h("button",{key:type,onClick:()=>output({name:type==="Skill"?"SKILL.md":type+".md",
                        text:template(type,{name:card.title},[{text:card.detail,kind:memoryTypes[card.category].label,at:card.at}])})},"生成"+type))),
                    h("div", { className: "dpm-row" },
                      h("button", { onClick: () => setEditing({ id: card.id, revision: memory.reviews?.[card.id]?.revision, scope: card.scope, category: card.category,
                        title: card.title, detail: card.detail }) }, "编辑"),
                      h("button", { disabled: !!running, onClick: () => {
                        if (window.confirm("归档后停止检索和推荐，并从组合移除。可以在记忆库恢复。"))
                          act("memory-review", { id: card.id, action: "archive", revision: memory.reviews?.[card.id]?.revision });
                      } }, "归档"),
                      h("button", { disabled: !!running, onClick: () => {
                        if (window.confirm("移除这条个人记忆？")) act("memory-remove", { id: card.id });
                      } }, "移除"))))))),
            shown.length > visible && h("button", { className: "dpm-more-cards", onClick: () => setVisible(n => n + 12) },
              "显示更多（" + (shown.length - visible) + "）"),
            !shown.length && h("div", { className: "dpm-memory-empty" }, h("h3", null, pending.loading && !memory
              ? "正在读取记忆…" : cards.length ? "没有符合条件的记忆" : "还没有已确认的记忆"),
              !cards.length && !pending.loading && h("p", null, "点击「新建记忆」直接记录，或从会话提炼经验、规则和做法。")))));
    }

    function Activity({ info, browse }) {
      const [span, setSpan] = useState(7);
      const [agent, setAgent] = useState("");
      const days = Array.from({ length: span }, (_, i) => recent(span - i - 1));
      const totals = {};
      const bars = days.map(date => {
        const entries = Object.entries(info.dates[date] || {});
        for (const [id, n] of entries) totals[id] = (totals[id] || 0) + n;
        const visible = entries.filter(([id]) => !agent || agent === id);
        return { date, visible, n: visible.reduce((sum, [, n]) => sum + n, 0) };
      });
      const peak = Math.max(1, ...bars.map(b => b.n));
      return h("section", { className: "pm-block" },
        h("div", { className: "dpm-row pm-between" },
          h("h3", null, "会话活动 · ", bars.reduce((sum, b) => sum + b.n, 0), " 次"),
          h("div", { className: "dpm-row" }, ...[7, 30, 365].map(n =>
            h("button", { key: n, "aria-pressed": n === span, onClick: () => { setSpan(n); setAgent(""); } }, n === 365 ? "近一年" : n + " 天")))),
        h("div", { className: "pm-bars", "data-span": span }, bars.map(({ date, visible, n }, i) => {
          const label = date + " · " + n + " 个会话 " + visible.map(([id, count]) => sources[id].name + " " + count).join(" ");
          return h("button", { key: date, title: label, "aria-label": label, disabled: !n,
            style: span === 365 ? { background: n ? "color-mix(in srgb,var(--pm-accent) " +
              Math.round(20 + 80 * Math.sqrt(n / peak)) + "%,var(--pm-paper))" : "var(--pm-line)" } : {},
            onClick: () => browse({ day: date, source: agent }) }, span !== 365 && h(React.Fragment, null,
              span === 7 && h("strong", null, n),
              h("span", { className: "pm-stack" }, visible.map(([id, count]) =>
                h("span", { key: id, style: { background: sources[id].color, height: count / peak * 100 + "%" } }))),
              span === 7 && h("small", null, date.slice(5).replace("-", "/"))));
        })),
        span !== 7 && h("div", { className: "dpm-row pm-between" }, h("small", null, days[0]), h("small", null, days.at(-1))),
        h("div", { className: "dpm-row" }, Object.entries(totals).map(([id, n]) =>
          h("button", { key: id, "aria-pressed": id === agent, onClick: () => setAgent(agent === id ? "" : id) },
            h(Source, { id }), " ", n)),
          h("button", { onClick: () => browse({ since: days[0], source: agent }) }, "查看会话 →")),
        h("small", null, "按会话记录日期统计 · UTC"));
    }

    function Discoveries({ data, brief, navigate, open, create, browse }) {
      const [kind, choose] = useState("");
      const [limit, more] = useState(10);
      if (!data.value) return h("p", { role: "status" }, data.error || "正在整理近期会话…");
      const { items, sessions, topics, failed } = data.value;
      const repeated = items.filter(item => item.kind === "重复问题");
      const patterns = items.filter(item => item.pattern);
      const filtered = brief ? [...patterns, ...repeated] : kind === "跨会话" ? patterns :
        items.filter(item => !kind || item.kind === kind);
      const recentRows = sessions.filter(row => row.at >= recent(6));
      const projects = new Set(recentRows.map(row => row.project).filter(Boolean));
      if (brief && !filtered.length && !failed && !data.error) return null;
      return h("section", { className: "pm-block pm-discoveries" },
        h("div", { className: "dpm-row pm-between" },
          h("h3", null, brief ? "多次提到的做法和问题" : "智能发现"),
          brief && h("button", { className: "pm-link", onClick: () => navigate("discover") }, "全部线索 →")),
        brief && (failed || data.error) ? h("small", null, data.error || "有 " + failed + " 个会话读取失败") :
        !brief && h("small", null, "最近 ", sessions.length, " 个会话 · 其中近 7 天涉及 ", projects.size, " 个项目",
          data.value.pending ? " · 后台更新 " + data.value.pending : "", data.error,
          failed ? " · 读取失败 " + failed : "", " · 线索需核实，提及次数不代表问题仍未解决"),
        !brief && patterns.length > 0 && h("button", { className: "pm-notice", "aria-pressed": kind === "跨会话",
          onClick: () => { choose(kind === "跨会话" ? "" : "跨会话"); more(10); } },
          "跨会话偏好与做法 · ", patterns.length, " 组　其中 ",
          patterns.filter(i => new Set(i.refs.map(r => r.source)).size > 1).length, " 组来自多个来源"),
        !brief && topics.length > 0 && h("div", { className: "dpm-row" }, "近期主题",
          topics.map(([topic, count]) => h("details", { key: topic },
            h("summary", null, topic, " × ", count),
            sessions.filter(s => s.topics?.includes(topic)).map(s =>
              h("button", { key:s.id, onClick: () => browse({id:s.id}) }, s.title.slice(0, 40)))))),
        !brief && h("div", { className: "dpm-row" }, ["", ...new Set(items.map(i => i.kind))].map(name =>
          h("button", { key: name, "aria-pressed": kind === name, onClick: () => { choose(name); more(10); } }, name || "全部"))),
        !data.value.scanning && !data.value.pending && !filtered.length && h("small", null, "暂无匹配线索。可打开会话生成摘要，整理问题、方案和决策。"),
        filtered.slice(0, brief ? 3 : limit).map(item => {
          const ref = item.refs[0];
          return h("details", { key: item.kind + item.text, className: "pm-finding" },
            h("summary", null, h("strong", null, item.pattern || item.kind, "　"), item.text.slice(0, brief ? 48 : 90), item.text.length > (brief ? 48 : 90) && "…",
              h("small", null, "　", item.refs.length, " 个会话 · ", new Set(item.refs.map(r => r.source)).size, " 个来源")),
            h("p", null, item.text),
            item.pattern && h("small", null, "多次提及不代表已验证或适用于所有项目，请逐条核对。"),
            item.refs.map(c => h("div", { className: "dpm-row", key: c.sessionId },
              h(Source, { id: c.source }), h("small", null, day(c.at), " · ", c.project || "未分配项目", " · ", c.ai ? "AI 归纳" : "原话线索"),
              h("button", { onClick: () => open(c) }, c.title.slice(0, 42), " #", c.position))),
            h("div", { className: "dpm-row" }, h("button", { onClick: () => browse({ id: ref.sessionId }) }, "查看完整会话"),
              h("button", { onClick: () => create({ id: "", title: item.text.slice(0, 45), detail: item.text, ref, refs: item.pattern ? item.refs : undefined,
                category: ["纠正", "偏好"].includes(item.kind) ? "rule" : "experience" }) }, "编辑后存为记忆")));
        }),
        !brief && filtered.length > limit && h("button", { onClick: () => more(limit + 10) }, "显示更多"));
    }

    function Attention({ project, create, onHandled }) {
      const request = useRequest("attention", {});
      const [expanded, expand] = useState({});
      const [busy, setBusy] = useState(null);
      const [handled, setHandled] = useState([]);
      const [error, report] = useState("");
      const [undo, setUndo] = useState(null);
      useEffect(() => {
        if (!undo || busy) return;
        const timer = setTimeout(() => setUndo(null), 7000);
        return () => clearTimeout(timer);
      }, [undo, busy]);
      async function reopen() {
        const { row, revision } = undo;
        setBusy(row); report("");
        try {
          await call("recap-complete", { project: row.project, id: row.id, done: false, revision });
          setHandled(previous => previous.filter(item => item !== row));
          setUndo(null);
          onHandled(row.project);
        } catch (problem) { report(problem.message); }
        finally { setBusy(null); }
      }
      async function run(row, op, input, button) {
        setBusy(row); report("");
        let result;
        try {
          result = await call(op, input);
        } catch (problem) {
          report(problem.message);
          setBusy(null);
          return;
        }
        onHandled(input.project);
        // A saved change must still take effect if the animation is interrupted.
        const id = op === "recap-complete" ? "tasks" : "reviews";
        const count = id === "tasks" ? tasks.length : reviews.length;
        await dismiss(button, count, expanded[id]).catch(() => {});
        if (op === "recap-complete" && result.revision) setUndo({ row, revision: result.revision });
        setHandled(previous => [...previous, row]);
        setBusy(null);
      }
      async function dismiss(button, count, expanded) {
        if (!button.isConnected || !button.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        const selector = count === 1 ? ".pm-queue" : ".pm-task,.pm-finding";
        const target = button.closest(selector);
        // When a hidden row will take this slot, keep its space during the fade.
        const frames = count > 2 && !expanded
          ? [{ opacity: 1 }, { opacity: 0 }]
          : [{ height: target.offsetHeight + "px", opacity: 1, overflow: "hidden" },
             { height: "0px", opacity: 0, overflow: "hidden", paddingBlock: "0px" }];
        await target.animate(frames, { duration: 180, easing: "ease-out", fill: "forwards" }).finished;
      }
      if (!request.value) return request.error ? h("small", { role: "alert" }, request.error) : null;
      const drafts = request.value.drafts ?? [];
      const tasks = request.value.tasks.filter(row => !handled.includes(row));
      const reviews = request.value.reviews.filter(row => !handled.includes(row));
      if (!drafts.length && !tasks.length && !reviews.length && !undo && !error) return null;
      function group(id, title, rows, render) {
        if (!rows.length) return null;
        return h("section", { className: "pm-queue", key: id },
          h("div", { className: "dpm-row" }, h("h3", null, title), h("strong", { className: "pm-badge" }, rows.length)),
          rows.slice(0, expanded[id] ? rows.length : 2).map(render),
          rows.length > 2 && h("button", { className: "pm-link", onClick: () => expand({ ...expanded, [id]: !expanded[id] }) },
            expanded[id] ? "收起" : "查看其余 " + (rows.length - 2) + " 条"));
      }
      return h("section", { className: "pm-block pm-attention", "aria-label": "需要处理" },
        undo && h("div", { className: "dpm-row pm-between", role: "status" },
          h("small", null, "已完成 · ", undo.row.title),
          h("button", { disabled: !!busy, onClick: reopen }, "撤销完成")),
        group("tasks", "待跟进", tasks, task =>
          h("article", { key: JSON.stringify([task.project, task.id]), className: "pm-task" },
            h("div", null, task.title === task.detail ? h("b", null, task.title) :
              h("details", null, h("summary", null, h("b", null, task.title)), h("p", null, task.detail)),
              h("button", { className: "pm-link", title: task.project, onClick: () => project(task.project) },
                task.blocked ? "先审核项目草稿" : projectName(task.project), " · ", day(task.at), " →")),
            !task.blocked && h("button", { disabled: !!busy, onClick: e => run(task, "recap-complete", {
              project: task.project, id: task.id, revision: task.revision, done: true }, e.currentTarget) }, busy === task ? "正在完成" : "标记完成"))),
        group("drafts", "项目回顾待核对", drafts, row =>
          h("article", { key: row.project, className: "pm-stack-col" },
            h("button", { className: "pm-link", title: row.project, onClick: () => project(row.project) },
              projectName(row.project), " · 核对 ", row.count, " 条草稿 →"),
            row.sample.map(item => h("div", { key: item.category },
              h("small", null, ({ decision: "决定", progress: "进展", followup: "跟进" })[item.category], " × ", item.count, "　"), item.title)))),
        group("reviews", "记忆待复核", reviews, card =>
          h("details", { key: card.id, className: "pm-finding" },
            h("summary", null, h("b", null, card.title), " · ", scopeLabel(card.scope)),
            h("p", null, card.detail),
            h("small", null, card.due ? "上次确认 " + day(card.last) + " · 复核日 " + day(card.due) : "缺少确认日期"),
            h("div", { className: "dpm-row" },
              h("button", { disabled: !!busy, onClick: e => run(card, "memory-review", {
                id: card.id, revision: card.revision, action: "confirm" }, e.currentTarget) }, "仍然适用"),
              h("button", { disabled: !!busy, onClick: () => create(card) }, "更新内容"),
              h("button", { disabled: !!busy, onClick: e => run(card, "memory-review", {
                id: card.id, revision: card.revision, action: "later" }, e.currentTarget) }, "7 天后提醒")))),
        error && h("p", { role: "alert", className: "dpm-error" }, error));
    }

    const profileMetrics = [["count", "会话"], ["days", "活跃日"], ["sources", "来源"],
      ["completed", "确认进展与完成跟进"], ["saved", "新增在用记忆"]];
    const difference = (a, b) => a === b ? "持平" : (a > b ? "+" : "") + (a - b);
    function periodSummary({ current: c, previous: p, projects, tech, questions, habits }) {
      const lines = [];
      if (!c.count) lines.push("本期没有带日期的会话。");
      else {
        lines.push("本期 " + c.days + " 个活跃日，共 " + c.count + " 个会话，覆盖 " + c.sources + " 个来源。");
        const leader = projects.find(row => row.path);
        if (leader) lines.push("讨论最多的项目是 " + leader.path + "，占本期会话的 " +
          Math.round(leader.count * 100 / c.count) + "%（上期 " + leader.previous + " 个会话）。");
        if (tech.length) lines.push("提及较多的技术有 " + tech.slice(0, 3).map(t => t.name).join("、") + "。");
      }
      if (c.completed || p.completed) lines.push("确认进展与完成跟进共 " + c.completed + " 项，上期 " + p.completed + " 项。");
      if (questions.length) lines.push("有 " + questions[0].count + " 个会话提到同一问题，可核对是否已有解决办法。");
      if (habits.length) lines.push("有反复表达的偏好，可展开核对原话。");
      return lines.join("");
    }
    function periodText(report) {
      const { current: c, previous: p, projects, tech, habits, questions, achievements } = report;
      const lines = ["个人知识画像 · " + c.start + " 至 " + c.end + "（UTC）",
        "对比 " + p.start + " 至 " + p.end, "", periodSummary(report), "",
        ...profileMetrics.map(([key, label]) => label + "　" + c[key] + "（上期 " + p[key] + "）"),
        "", "项目分布（按会话量）", ...projects.map(r => (r.path || "未分配项目") + "　" + r.count),
        "", "技术提及（按会话量）", ...tech.map(r => r.name + "　" + r.count + "（上期 " + r.previous + "）"),
        "", "反复表达的偏好", ...habits.map(r => r.text + "（" + r.count + " 个会话）"),
        "", "重复问题", ...questions.map(r => r.text + "（" + r.count + " 个会话）"),
        "", "近期确认的进展与完成的跟进", ...achievements.map(r => day(r.at) + "　" + r.project + "　" + r.title),
        "", coverage(report), "仅依据本机记录，提及频次不能说明熟练程度或实际工时。"];
      return lines.join("\n");
    }
    function coverage({ current: c, previous: p, sampleLimit }) {
      return "技术和线索按用户消息统计，每期最多取最近 " + sampleLimit + " 个会话。本期覆盖 " +
        c.analyzed + "/" + c.count + "，上期 " + p.analyzed + "/" + p.count + "。";
    }

    function Profile({ version, project, open }) {
      const [span, range] = useState(7);
      const [offset, move] = useState(0);
      const [all, expand] = useState(false);
      const request = useRequest("profile", { version, span, offset });
      const report = request.value;
      const { current, previous, projects, tech, habits, questions, achievements } = report ?? {};
      const loading = report?.scan?.active || !!report?.pending;
      function download() {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([periodText(report)], { type: "text/plain;charset=utf-8" }));
        link.download = "personal-memory-" + current.start + "-" + current.end + ".txt";
        link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1500);
      }
      function refs(row) {
        return h("div", { className: "dpm-row" }, row.refs.map(r =>
          h("button", { key: r.sessionId, onClick: () => open(r), title: r.project },
            day(r.at), " · ", sources[r.source].name, " #", r.position)));
      }
      function findings(title, rows) {
        return h("section", { className: "pm-block" }, h("h3", null, title),
          !rows.length && h("small", null, loading ? "正在整理…" : "本期未找到跨会话重复线索。"),
          rows.map(r => h("details", { key: r.refs[0].sessionId + ":" + r.refs[0].position, className: "pm-finding" },
            h("summary", null, h("strong", null, r.count, " 个会话 · ", r.sources, " 个来源　"), r.text), refs(r))));
      }
      return h("div", { className: "pm-home pm-profile" },
        h("div", { className: "dpm-row pm-between" }, h("h2", null, "个人知识画像"),
          h("div", { className: "dpm-row" }, [7, 30, 90].map(n =>
            h("button", { key: n, "aria-pressed": span === n, onClick: () => { range(n); move(0); expand(false); } }, n, " 天")))),
        h("div", { className: "dpm-row" },
          h("button", { disabled: offset >= 52, onClick: () => move(offset + 1) }, "上一期"),
          h("strong", null, current ? current.start + " 至 " + current.end : "正在统计…"),
          h("button", { disabled: !offset, onClick: () => move(offset - 1) }, "下一期"),
          offset > 0 && h("button", { onClick: () => move(0) }, "回到本期")),
        request.error && h("p", { role: "alert" }, request.error),
        report && h(React.Fragment, null,
          h("small", null, "按 UTC 会话日期汇总 · 对比 ", previous.start, " 至 ", previous.end),
          h("div", { className: "pm-metrics" }, profileMetrics.map(([key, label]) =>
            h("div", { key, className: "pm-block" }, h("small", null, label), h("b", null, current[key]),
              h("small", null, "上期 ", previous[key], " · ", difference(current[key], previous[key]))))),
          h("section", { className: "pm-block pm-summary" }, h("h3", null, "本期总结"),
            h("p", null, !current.count && loading ? "正在汇总记录…" : periodSummary(report)),
            h("small", null, coverage(report), " 不统计工时或熟练度。"),
            report.scan?.error && h("small", { role: "alert" }, report.scan.error),
            loading && h("small", { role: "status" }, report.scan?.active ? "正在扫描本机会话…" : "后台更新中，剩余 " + report.pending + " 个会话"),
            !!(current.failed + previous.failed) && h("small", null, "两个周期共 ", current.failed + previous.failed, " 个会话读取失败，刷新可重试。"),
            h("div", { className: "dpm-row" }, h("button", { disabled: loading, onClick: download }, "下载本期总结"),
              h("small", null, "文本含项目路径及用户摘录，请妥善保管。"))),
          h("div", { className: "pm-columns" },
            h("section", { className: "pm-block" }, h("h3", null, "项目分布 · 全部会话"),
              !projects.length && h("small", null, "暂无项目记录。"),
              projects.slice(0, all ? projects.length : 6).map(r =>
                h("button", { key: r.path, className: "pm-distribution", disabled: !r.path, onClick: () => project(r.path) },
                  h("span", null, r.path || "未分配项目"), h("small", null, r.count, " · ", difference(r.count, r.previous)),
                  h("meter", { min: 0, max: current.count, value: r.count, "aria-label": r.path || "未分配项目" }))),
              projects.length > 6 && h("button", { onClick: () => expand(!all) }, all ? "收起" : "显示全部项目")),
            h("section", { className: "pm-block" }, h("h3", null, "技术提及 · 按会话去重"),
              !tech.length && h("small", null, loading ? "正在整理…" : "未匹配到已知技术名称。"),
              tech.map(r => h("details", { key: r.name, className: "pm-finding" },
                h("summary", null, h("strong", null, r.name), "　", r.count, " 个会话 · 上期 ", r.previous, " · ", difference(r.count, r.previous)),
                refs(r))))),
          h("small", null, "展开可查看最近 5 条出处。偏好和问题各展示最多 8 组，均为待核实线索。"),
          h("div", { className: "pm-columns" }, findings("反复表达的偏好", habits), findings("高频问题", questions)),
          h("section", { className: "pm-block" }, h("h3", null, "近期确认进展与已完成跟进"),
            !achievements.length && h("small", null, "本期还没有已确认的进展或已完成的跟进。"),
            achievements.map(r => h("button", { key: JSON.stringify([r.project, r.id]), className: "pm-line", onClick: () => project(r.project) },
              h("span", null, r.title), h("small", null, day(r.at), " · ", projectName(r.project)))))));
    }

    function Reuse({ row, open }) {
      const [visible, show] = useState(false);
      const [status, report] = useState("");
      const request = useRequest("personal-matches", visible && { id: row.id });
      return h("div", { className: "pm-reuse" },
        h("button", { className: "pm-link", "aria-expanded": visible,
          onClick: () => { show(!visible); report(""); } }, visible ? "收起相关记忆 ↑" : "查找相关记忆（含仅自己可见）"),
        visible && h(React.Fragment, null,
          h("small", null, request.error || (request.loading ? "正在比对…" : request.value?.length ?
            "按你的提问和记忆标题匹配，仅在本机展示。请核对适用条件。" : "未找到匹配的记忆。")),
          request.value?.map(({ card, hits }) => h("details", { className: "pm-finding", key: card.id },
            h("summary", null, card.title),
            h("small", null, scopeLabel(card.scope), " · 匹配词 ", hits.join("、")),
            h("p", null, card.detail), h(Evidence, { refs: card.evidence, open }),
            h("button", { onClick: async () => {
              try { await navigator.clipboard.writeText(card.title + "\n\n" + card.detail); report("已复制到剪贴板"); }
              catch { report("无法复制，请手动选择文字"); }
            } }, "复制这条记忆"))),
          status && h("small", { role: "status" }, status)));
    }

    function Takeaways({ data, open, create, navigate }) {
      const sessions = data.value?.sessions ?? [];
      const picks = sessions.flatMap(row => (row.takeaways ?? []).map(item => ({ item, row })));

      const seen = new Set();
      const unique = picks.filter(({ item }) => !seen.has(item.text) && seen.add(item.text));
      const [all, showAll] = useState(false);
      if (!picks.length) return null;
      return h("section", { className: "pm-block pm-picks" },
        h("div", { className: "dpm-row pm-between" }, h("h3", null, "值得留下的原话"),
          h("button", { className: "pm-link", onClick: () => navigate("extract") }, "提炼会话 →")),
        h("small", null, "最近 ", sessions.length, " 个会话 · 本地筛选，尚未确认为记忆"),
        unique.slice(0, all ? unique.length : 3).map(({ item, row }) => {
          const ref = { sessionId: row.id, title: row.title, position: item.position, digest: row.takeawayDigest };
          return h("article", { key: row.id + ":" + item.kind },
            h("div", { className: "dpm-row" }, h("b", null, item.kind), h(Source, { id: row.source }),
              h("small", { title: row.project }, projectName(row.project || ""), " · ", day(row.at))),
            h("p", null, item.text),
            h("div", { className: "dpm-row" },
              h("button", { className: "pm-link", onClick: () => open(ref) }, "查看上下文 #", item.position),
              h("button", { onClick: () => create({ id: "", title: item.text.slice(0, 45), detail: item.text,
                category: item.kind === "规则" ? "rule" : item.kind === "做法" ? "reusable" : "experience", scope: "", ref }) }, "编辑后保存")));
        }),
        unique.length > 3 && h("button", { onClick: () => showAll(!all) }, all ? "收起" : "查看全部 " + unique.length + " 条原话"));
    }

    const reportGroups = [
      ["achievements","已确认成果"], ["outcomes","用户反馈与决定"], ["lessons","方法、纠正和失败经验"],
      ["ideas","新想法"], ["followups","值得核对的后续"], ["claims","助手报告的进展 · 未验收"],
    ];
    function Note({ text, name, close }) {
      const [body, edit] = useState(text);
      const [status, report] = useState("");
      const dialog = useRef(null);
      useEffect(() => { dialog.current.showModal(); }, []);
      return h("dialog", { className:"dpm-dialog pm-note", ref:dialog, onClose:close, "aria-label":"编辑导出内容" },
        h("div", { className:"dpm-row pm-between" }, h("h2", null, "编辑导出内容"), h("button", {onClick:close},"关闭")),
        h("p", null, "含历史摘录，请核对内容和隐私。关闭后放弃本次编辑。"),
        h("textarea", { rows:16, value:body, onChange:e => edit(e.target.value), "aria-label":"Markdown 草稿" }),
        h("div", { className:"dpm-row" },
          h("button", { disabled:!body.trim(), onClick:async () => {
            try { await navigator.clipboard.writeText(body); report("已复制"); } catch { report("复制失败，请手动选择文字。"); }
          } }, "复制"),
          h("button", { disabled:!body.trim(), className:"dpm-primary", onClick:() => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob([body], {type:"text/markdown;charset=utf-8"}));
            link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          } }, "下载 " + name),
          name !== "SKILL.md" && h("button",{disabled:!body.trim(),onClick:async()=>{
            if (!window.showSaveFilePicker) {
              report("当前宿主不支持选择文件夹。请下载 Markdown，放入 Obsidian 库目录，或复制后粘贴到新笔记。"); return;
            }
            try {
              const handle=await window.showSaveFilePicker({suggestedName:name,types:[{description:"Markdown",accept:{"text/markdown":[".md"]}}]});
              if ((await handle.getFile()).size) {report("文件已有内容，请选择新的文件名。");return;}
              const stream=await handle.createWritable();
              await stream.write(body); await stream.close(); report("已保存到所选位置。");
            } catch(e){ report(e.name==="AbortError"?"已取消。":"保存失败，请改用下载。"); }
          }},"另存到 Obsidian 库"),
          h("small", {role:"status"}, status)));
    }
    function outputLine(e) {
      return "- " + e.kind + " · " + (e.text || e.title) + "  (" + day(e.at) +
        (e.source ? " · " + sources[e.source].name + " · " + e.title + " #" + e.position : "") + ")";
    }
    function reportNote(r) {
      return ["# 个人回顾 " + r.start + " 至 " + r.end, "按 UTC · " + r.sessions + " 个会话有可读摘录",
        ...reportGroups.flatMap(([key,label]) => ["## " + label, r[key].map(outputLine).join("\n") || "暂无记录"]),
        "## 关注方向（本期 / 上期会话数）", r.trends.map(t => "- " + t.name + " " + t.count + " / " + t.before).join("\n")].join("\n\n");
    }
    function template(type, group, selected) {
      const title = group.name;
      const lines = selected.map(r => r.text);
      const task = title.split(" · ")[0];
      const guide = {
        提交:["核对仓库、目标分支和工作区差异，区分本次改动与已有修改。","仅暂存约定文件，检查敏感内容和本机路径，运行相关测试。","核对提交编号及剩余差异。仅在请求包含推送时检查远端分支和推送结果。"],
        更新:["核对本地版本、安装来源和未保存修改。","比对版本差异与依赖变化，更新前确认可以回退。","检查实际加载的版本，用原场景复测，并记录回退方式。"],
        安装:["确认平台、软件来源、所需权限和适用版本。","核对依赖，按已确认的来源安装。","重开目标应用，核对版本并验证一个真实用例。"],
        整理:["明确时间范围和资料来源，保留原始记录。","按主题合并重复项，标出冲突和未核实结论。","抽查出处、数量、遗漏和隐私范围。"],
        发布:["确认发布目标、版本及授权范围。","先构建、测试并检查待发布内容。","核对线上版本和入口，记录失败回退步骤。"],
        测试:["记录环境、前置数据和预期结果。","覆盖正常操作、失败和恢复路径。","保留实际结果和可重现步骤。"],
        修复:["记录复现条件和原始错误。","隔离原因，增加失败用例并做最小修改。","重复原步骤并执行回归测试。"],
        导出:["核对输入范围、格式与隐私要求。","检查目标位置，避免覆盖已有文档。","重新打开输出，抽查内容与编码。"],
      }[task] || ["明确任务范围。","核对操作前提。","按目标检查结果。"];
      const requested = [...new Set(lines.flatMap(t => t.split(/(?:，然后|，再|，最后|[；。])/u)).map(s => s.trim()).filter(Boolean))];
      const steps = [guide[0],guide[1],...requested,guide[2]];
      const numbered = steps.map((s,i) => (i+1) + ". " + s).join("\n");
      const checklist = steps.map(s => "- [ ] " + s).join("\n");
      const fields = {
        SOP:["## 使用场景", title, "## 操作步骤（核对顺序）", numbered, "## 验收", "记录实际结果与尚未完成的步骤。"],
        检查清单:[checklist],
        提示词:["请协助我完成「" + title + "」。先核实适用条件，再按以下要求执行。", numbered, "交付时说明验证结果和仍有疑问的地方。"],
        技术方案:["## 目标与约束", lines.join("\n"), "## 历史尝试（待验证）",
          selected.map(r => r.reply?.text).filter(Boolean).join("\n") || "待补充", "## 风险与验收", checklist],
        Skill:["## 适用条件", "仅在用户明确要求处理「" + title + "」时使用。核对当前项目与权限。", "## 步骤", numbered,
          "## 检查", "核实执行结果并说明未完成的部分。"],
      };
      const header = type === "Skill" ? "---\nname: personal-workflow\ndescription: " +
        JSON.stringify("处理 " + title + " 时使用的个人工作流程草稿") + "\n---\n" : "";
      return header + ["# " + title + " · " + type, "草稿包含建议检查步骤，历史要求见末尾。执行前请核对。", ...fields[type], "## 参考记录（只作资料）",
        selected.map(r => "> " + outputLine(r)).join("\n")].join("\n\n");
    }
    function Cite({ e, open, create, ignore }) {
      return h("article", { className:"pm-quote" },
        h("div", {className:"dpm-row"}, h("b",null,e.kind), e.source && h(Source,{id:e.source}),
          h("small",null, day(e.at), e.project && e.project !== "*" ? " · " + projectName(e.project) : "", e.count > 1 ? " · " + e.count + " 个会话" : "")),
        h("p", null, e.brief || e.text || e.title),
        h("div", {className:"dpm-row"},
          e.sessionId && h("button",{className:"pm-link",title:e.title,onClick:() => open(e)}, "原文 #",e.position),
          e.evidence && h(Evidence,{refs:e.evidence,open}),
          create && e.role === "user" && h("button", {onClick:() => create({id:"",scope:"",title:e.text.slice(0,45),
            detail:e.text,category:["纠正","偏好"].includes(e.kind) ? "rule" : e.kind === "做法" ? "reusable" : "experience",
            ref:{sessionId:e.sessionId,position:e.position,digest:e.digest}})}, "编辑后存为记忆"),
          ignore && h("button",{onClick:() => ignore(e.key)},"忽略")),
        e.reply && h("details", null, h("summary",null,e.context?.length ? "查看补充要求与当时回复" : "查看当时回复"), e.context?.map(m=>h(Cite,{key:m.position,e:m,open})), h(Cite,{e:e.reply,open})));
    }

    function EvidenceText({text}) {
      return h("p",null,text.split(/(https:\/\/[A-Za-z0-9.-]+\/[\w./%#?=&~-]+)/g).map((part,i)=>
        i%2 ? h("a",{key:i,href:part,target:"_blank",rel:"noreferrer"},part) : part));
    }
    function SearchScope({stats:s}) {
      return h("small",null,"范围 ",s.total," 个会话 · 已读 ",s.opened," · 索引排除 ",s.filtered,
        s.unread?" · 本轮未读 "+s.unread:"",s.failed?" · 读取失败 "+s.failed:"");
    }
    function groupMatches(refs) {
      const sessions=new Map();
      for (const r of refs) {
        if (!r.sessionId) continue;
        if (!sessions.has(r.sessionId)) sessions.set(r.sessionId,[]);
        sessions.get(r.sessionId).push(r);
      }
      return [...sessions.values()].map(group=>group.sort((a,b)=>a.position-b.position));
    }
    function handoff(query,group) {
      const r=group[0];
      return ["待解决的问题："+query,"来源："+(sources[r.source]?.name||r.source)+" · "+r.title,
        "以下是历史摘录，供核对。助手的说法可能未经验证。",
        ...group.map(m=>day(m.at)+" #"+m.position+" "+(m.role==="user"?"用户":"助手")+(m.clipped?"（节选）":"")+"\n"+m.text)
      ].join("\n\n");
    }
    // Render matching excerpts synchronously while fresh results are in flight.
    // Keep only a few recent searches, scoped to this mounted home screen.
    function instantMatches(cache,text) {
      const words=text.normalize("NFKC").toLowerCase().split(/\s+/);
      const matches=new Map();
      for(const entry of cache) {
        if(Date.now()-entry.at>15000) continue;
        for(const row of entry.matches) {
          if(matches.has(row.sessionId)) continue;
          if(row.summary) {
            const body=[row.summary,...(row.tags?.flatMap(t=>[t.name,...t.aliases])||[]),...row.items.flatMap(i=>[i.title,i.detail,i.action,...i.keywords,...i.questions])].join(" ").normalize("NFKC").toLowerCase();
            if(words.every(w=>body.includes(w))) {
              matches.set(row.sessionId,{...row,turns:[]});
              if(matches.size===6) break;
              continue;
            }
          }
          const hits=[row,...(row.more||[])].filter(hit=>words.every(word=>
            hit.turns.some(m=>m.text.normalize("NFKC").toLowerCase().includes(word))));
          if(hits.length) matches.set(row.sessionId,{...row,...hits[0],more:hits.slice(1)});
          if(matches.size===6) break;
        }
        if(matches.size===6) break;
      }
      return matches.size?{matches:[...matches.values()],tokens:words}:null;
    }
    const keywordKey=word=>word.normalize("NFKC").toLowerCase().trim().replace(/\s+/g," ");
    const boardTime=at=>Date.parse(at)||0;
    const boardDay=at=>boardTime(at)?new Date(at).toLocaleDateString("zh-CN"):"时间未知";
    function tagStats(rows) {
      const groups=new Map();
      for(const r of rows) {
        const labels=r.tags?.length?r.tags:[{name:"未归类"}];
        for(const {name:word,aliases=[]} of labels) {
          const key=keywordKey(word);
          if(!groups.has(key)) groups.set(key,{key,word,aliases:new Set(),all:new Set(),days:new Set()});
          const g=groups.get(key);
          for(const alias of aliases) g.aliases.add(alias);
          g.all.add(r.sessionId);
          if(boardTime(r.at)) g.days.add(boardDay(r.at));
        }
      }
      return [...groups.values()].sort((a,b)=>b.all.size-a.all.size||b.days.size-a.days.size||a.word.localeCompare(b.word));
    }

    // Calendar days keep the heatmap stable across daylight saving changes.
    function calendarDay(time) {
      const d=new Date(time);
      return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000;
    }

    function atlasData(rows,span,now=Date.now()) {
      const today=calendarDay(now);
      const dated=rows.map(row=>({row,at:boardTime(row.at)}));
      const age=at=>at?today-calendarDay(at):Infinity;
      for(const d of dated) d.age=age(d.at);
      const visible=dated.filter(({at,age})=>!span||(at<=now&&age<span));
      const tags=tagStats(visible.map(x=>x.row));
      const times=new Map(dated.map(d=>[d.row.sessionId,d]));
      const oldest=visible.reduce((n,{at,age})=>at?Math.max(n,age):n,0);
      const width=Math.ceil((span||Math.max(7,oldest+1))/7);
      const date=n=>new Date((today-n)*86400000).toISOString().slice(0,10);
      const ranges=Array.from({length:7},(_,i)=>{
        const end=(6-i)*width,start=end+width-1;
        return {label:date(end).slice(5),title:start===end?date(end):date(start)+" 至 "+date(end)};
      });
      const past=new Map();
      for(const {row,at,age} of dated) {
        if(!at||at>now||age<7) continue;
        for(const key of new Set((row.tags||[]).map(t=>keywordKey(t.name)))) {
          past.set(key,(past.get(key)||0)+Number(age<14));
        }
      }
      for(const g of tags) {
        g.cells=ranges.map(()=>new Set());
        g.last=0;
        g.week=0;
        for(const id of g.all) {
          const {at,age}=times.get(id);
          g.last=Math.max(g.last,at);
          if(!at||at>now) continue;
          g.cells[6-Math.floor(age/width)].add(id);
          if(age<7) g.week++;
        }
        g.delta=g.week-(past.get(g.key)||0);
        g.fresh=g.week>0&&!past.has(g.key);
      }
      const actual=tags.filter(g=>g.word!=="未归类");
      const rising=actual.filter(g=>!g.fresh&&g.delta>0).sort((a,b)=>b.delta-a.delta);
      const added=actual.filter(g=>g.fresh).sort((a,b)=>b.week-a.week);
      return {tags,ranges,rising,added};
    }

    function tagLinks(tags,focus) {
      if(!focus) return [];
      return tags.filter(g=>g!==focus).map(g=>{
        const all=new Set();
        for(const id of g.all) if(focus.all.has(id)) all.add(id);
        return {...g,all,word:focus.word+" × "+g.word,peer:g.word};
      }).filter(g=>g.all.size).sort((a,b)=>b.all.size-a.all.size);
    }

    // Split on the longer side near half of the accumulated weight.
    function tagTiles(groups,x=0,y=0,w=100,hgt=100) {
      if(!groups.length) return [];
      if(groups.length===1) return [{g:groups[0],x,y,w,hgt}];
      const total=groups.reduce((sum,g)=>sum+g.all.size,0);
      let middle=1,sum=groups[0].all.size;
      while(middle<groups.length-1&&2*sum+groups[middle].all.size<=total)
        sum+=groups[middle++].all.size;
      const across=w*2>hgt,dx=across?w*sum/total:0,dy=across?0:hgt*sum/total;
      return [...tagTiles(groups.slice(0,middle),x,y,dx||w,dy||hgt),
        ...tagTiles(groups.slice(middle),x+dx,y+dy,w-dx,hgt-dy)];
    }

    function TagAtlas({atlas,span,setSpan,topic,current,change,focus,links}) {
      const [view,switchView]=useState("分布"),[query,search]=useState(""),[sort,order]=useState("频次"),[page,go]=useState(0);
      const {tags,ranges,rising,added}=atlas;
      const selected=topic?.kind==="tags"?current:null;
      function hit(g,extra={},name=g.word) {
        const pressed=!!selected&&topic.key===g.key&&topic.cell===extra.cell&&topic.focus===extra.focus;
        return {key:g.key,title:name+" · "+g.all.size+" 个会话","aria-pressed":pressed,
          onClick:()=>change("activity",pressed?null:{kind:"tags",key:g.key,...extra})};
      }
      const chip=g=>h("button",hit(g),g.word,h("small",null,g.all.size));
      function distribution() {
        let top=tags.slice(0,8),tiles=tagTiles(top);
        while(tiles.some(t=>t.w<14||t.hgt<21)) tiles=tagTiles(top=top.slice(0,-1));
        return h(React.Fragment,null,

          h("div",{className:"pm-treemap","aria-label":"高频标签，面积表示会话数"},tiles.map(({g,x,y,w,hgt})=>
            h("button",{...hit(g),style:{left:x+"%",top:y+"%",width:w+"%",height:hgt+"%","--intensity":Math.round(9+36*g.all.size/top[0].all.size)+"%"}},
              h("span",null,g.word),h("b",null,g.all.size)))),
          top.length<4&&tags.length>top.length&&h("div",{className:"dpm-row pm-facets"},tags.slice(top.length,4).map(chip)));
      }
      function trends() {
        const top=tags.filter(g=>g.cells.some(c=>c.size)).slice(0,6);
        if(!top.length) return h("small",null,"没有可用的会话日期。");
        const max=Math.max(...top.flatMap(g=>g.cells.map(c=>c.size)));
        return h(React.Fragment,null,h("small",null,"按会话数着色 · 列头为截止日"),
          h("div",{className:"pm-heat"},h("small",null,"标签"),ranges.map(r=>h("small",{key:r.title,title:r.title},r.label)),
            top.map(g=>h(React.Fragment,{key:g.key},h("button",hit(g),g.word),
              g.cells.map((all,i)=>{
                const name=g.word+" · "+ranges[i].title;
                return h("button",{...hit({...g,all},{cell:i},name),key:i,disabled:!all.size,
                  "aria-label":name+" · "+all.size+" 个会话",style:{"--intensity":Math.round(3+42*all.size/max)+"%"}},all.size||"–");
              })))));
      }
      function relations() {
        const peers=links.slice(0,5);
        if(!peers.length) return h("small",null,"「",focus.word,"」没有共同出现的标签。可在全部标签中另选中心。");
        return h(React.Fragment,null,h("small",null,"共同出现的会话"),
          h("div",{className:"pm-links"},h("button",hit(focus),focus.word," · ",focus.all.size),
            h("svg",{viewBox:"0 0 100 100",preserveAspectRatio:"none","aria-hidden":true},
              peers.map((g,i)=>{
                const y=100*(i+.5)/peers.length;
                return h("path",{key:g.key,d:"M0 50 C50 50 50 "+y+" 100 "+y,fill:"none",
                stroke:"currentColor",strokeWidth:1+3*g.all.size/peers[0].all.size,vectorEffect:"non-scaling-stroke"});
              })),
            h("div",null,peers.map(g=>h("button",hit(g,{focus:focus.key}),g.peer," · ",g.all.size)))));
      }
      function directory() {
        const q=keywordKey(query);
        const list=tags.filter(g=>g.key.includes(q)||[...g.aliases].some(alias=>keywordKey(alias).includes(q)));
        if(sort==="最近") list.sort((a,b)=>b.last-a.last);
        const pages=Math.ceil(list.length/12),index=Math.max(0,Math.min(page,pages-1));
        return h(React.Fragment,null,h("div",{className:"dpm-row"},
          h("input",{placeholder:"搜索标签或别名","aria-label":"搜索标签或别名",value:query,onChange:e=>{search(e.target.value);go(0);}}),
          h("select",{"aria-label":"标签排序",value:sort,onChange:e=>{order(e.target.value);go(0);}},
            h("option",null,"频次"),h("option",null,"最近")),h("small",null,list.length+" 个匹配")),
          h("div",{className:"pm-facets dpm-row"},list.slice(index*12,index*12+12).map(chip)),
          pages>1&&h("div",{className:"dpm-row"},h("button",{disabled:!index,onClick:()=>go(index-1)},"上一页"),
            index+1+" / "+pages,h("button",{disabled:index+1>=pages,onClick:()=>go(index+1)},"下一页")));
      }
      return h("section",{className:"pm-chart pm-atlas","aria-label":"关注图谱"},
        h("div",{className:"dpm-row pm-between"},h("strong",null,"关注图谱"),
          h("div",{className:"pm-chart-nav"},["分布","趋势","关联","全部标签"].map(name=>
            h("button",{key:name,"aria-pressed":view===name,onClick:()=>switchView(name)},name,name==="全部标签"?" "+tags.length:""))),
          h("select",{"aria-label":"图谱时间范围",value:span,onChange:e=>{setSpan(Number(e.target.value));go(0);if(selected) change("activity");}},
            [7,28,84,0].map(n=>h("option",{key:n,value:n},n?"近 "+n+" 天":"全部时间")))),
        !tags.length?h("small",null,"这段时间没有标签，请切换时间范围。"):
          view==="分布"?distribution():view==="趋势"?trends():view==="关联"?relations():directory(),
        view==="分布"&&(rising.length+added.length>0)&&h("div",{className:"dpm-row pm-facets"},
          rising.length>0&&h("small",{title:"最近 7 天会话数比前 7 天增加"},"近 7 天升温"),
          rising.slice(0,2).map(g=>h("button",hit(g),g.word," ↑",g.delta)),
          added.length>0&&h("small",{title:"当前项目和 Agent 范围内，最近 7 天首次出现"},"近 7 天新增"),
          added.slice(0,2).map(g=>h("button",hit(g),g.word))),
        selected&&h("div",{className:"dpm-row pm-facets",role:"status"},selected.word," · ",selected.all.size," 个会话",
          h("button",{onClick:()=>change("activity")},"清除标签")));
    }

    function boardStats(rows,now=Date.now()) {
      const groups=new Map(),actions=new Map(),projects=new Map(),achievements=[];
      const recent=at=>boardTime(at)>=now-7*86400000 && boardTime(at)<=now;
      const counts={"决策":0,"经验":0,"成果":0,"偏好":0};
      const sessions=rows.filter(row=>row.summary).sort((a,b)=>boardTime(b.at)-boardTime(a.at));
      for(const row of sessions) {
        projects.set(row.project,(projects.get(row.project)||0)+1);
        for(const item of row.items) {
          if(Object.hasOwn(counts,item.kind)) counts[item.kind]++;
          if(item.kind==="成果") achievements.push({row,item});
          const activity=item.groupAction===undefined?item.action:item.groupAction;
          if(activity && item.basis!=="待核实" && !item.conflictsWith && boardTime(item.at)) {
            const key=keywordKey(activity);
            if(!actions.has(key)) actions.set(key,{key,word:activity,all:new Set(),days:new Set()});
            const action=actions.get(key);
            action.all.add(row.sessionId);
            action.days.add(boardDay(item.at));
          }
          for(const word of item.groupTopic?[item.groupTopic,...item.keywords]:item.keywords) {
            const key=keywordKey(word);
            if(!key || ["项目","优化","工作","用户","助手","会话"].includes(key)) continue;
            if(!groups.has(key)) groups.set(key,{key,word,all:new Set(),week:new Set(),days:new Set(),projects:new Set()});
            const g=groups.get(key);
            g.all.add(row.sessionId);
            if(recent(item.at)) g.week.add(row.sessionId);
            if(boardTime(item.at)) g.days.add(boardDay(item.at));
            if(row.project) g.projects.add(row.project);
          }
        }
      }
      const list=[...groups.values()];
      const rank=(a,b)=>b.all.size-a.all.size||b.days.size-a.days.size||a.word.localeCompare(b.word);
      return {sessions,projects,recent,counts,
        achievements:achievements.sort((a,b)=>boardTime(b.item.at)-boardTime(a.item.at)),
        hot:list.filter(g=>g.week.size>=2).sort((a,b)=>b.week.size-a.week.size||rank(a,b)),
        repeated:[...actions.values()].filter(g=>g.all.size>=2&&g.days.size>=2).sort(rank),
        common:list.filter(g=>g.projects.size>=2).sort((a,b)=>b.projects.size-a.projects.size||rank(a,b))
      };
    }

    // Keep one verified snapshot per panel. Switching tabs neither cancels a
    // useful read nor starts a duplicate. A new library version invalidates it.
    function useDistillation(active,version,scanRevision) {
      const [state,set]=useState({});
      const job=useRef(null);
      const fresh=useRef(null);
      function cancel() {
        job.current?.abort();
        job.current=null;
      }
      useEffect(()=>{
        fresh.current=null;
        set({});
        return cancel;
      },[version]);
      async function load(force=false) {
        if(job.current && !force) return;
        if(!force && fresh.current?.scan===scanRevision && Date.now()-fresh.current.at<30000) return;
        cancel();
        const controller=new AbortController();
        controller.revision=scanRevision;
        job.current=controller;
        const {signal}=controller;
        set(old=>({...old,busy:true,error:null}));
        try {
          let value=await call("distill-list",{fast:!force&&!fresh.current},signal);
          if(signal.aborted) return;
          if(value.checking||value.scanning) {
            set({version,value,busy:true});
            value=await call("distill-list",{},signal);
            if(signal.aborted) return;
          }
          fresh.current={at:Date.now(),scan:scanRevision};
          set({version,value});
        } catch(error) {
          if(!signal.aborted) {
            fresh.current=null;
            set(old=>({...old,busy:false,error:error.message}));
          }
        } finally {
          if(job.current===controller) job.current=null;
        }
      }
      useEffect(()=>{
        if(active) load(!!job.current && job.current.revision!==scanRevision);
      },[active,version,scanRevision]);
      function applyPreferenceChanges({changed,removed}) {
        cancel();
        fresh.current=null;
        const updates=new Map(changed.map(f=>[f.id,f]));
        const deleted=new Set(removed);
        set(old=>old.version!==version||!old.value?old:{
          ...old,busy:false,value:{...old.value,findings:old.value.findings
            .filter(f=>!deleted.has(f.id)).map(f=>updates.has(f.id)?{...f,...updates.get(f.id)}:f)}
        });
        // A partial first paint or deletion needs a new background snapshot.
        // Never make the save wait for it.
        if(state.value?.checking||state.value?.scanning||removed.length) void load(true);
      }
      return {...state,value:state.version===version?state.value:null,refresh:()=>load(true),applyPreferenceChanges};
    }

    function chartRows(stats,projects) {
      const byDays=[...stats.repeated].sort((a,b)=>b.days.size-a.days.size||b.all.size-a.all.size);
      return [
        {id:"hot",name:"近 7 天热点",hint:"最近 7 天至少两个会话提及的关键词",unit:"个会话",
          rows:stats.hot.map(g=>({key:g.key,name:g.word,count:g.week.size}))},
        {id:"repeated",name:"反复做的事",hint:"跨天且在多个会话中出现的动作",unit:"天",
          rows:byDays.map(g=>({key:g.key,name:g.word,count:g.days.size,extra:g.all.size+" 个会话"}))},
        {id:"common",name:"项目共性",hint:"至少两个项目都提到的关键词",unit:"个项目",
          rows:stats.common.map(g=>({key:g.key,name:g.word,count:g.projects.size,paths:[...g.projects]}))},
        {id:"projects",name:"活跃项目",hint:"当前 Agent 范围内有总结的会话数",unit:"个会话",
          rows:[...projects].sort((a,b)=>b[1]-a[1]).map(([key,count])=>({key,count}))}
      ];
    }

    function BoardChart({charts,kind,pick,label,project,choose,topic,change}) {
      const chart=charts.find(c=>c.id===kind)||charts.find(c=>c.rows.length);
      if(!chart) return null;
      const projects=chart.id==="projects";
      const peak=chart.rows[0]?.count;
      return h("section",{className:"pm-chart","aria-label":"提炼统计"},
        h("div",{className:"pm-chart-nav",role:"group","aria-label":"统计维度"},
          charts.map(c=>h("button",{key:c.id,title:c.hint,"aria-pressed":c===chart,onClick:()=>{
            pick(c.id);
            if(topic&&topic.kind!=="tags") change("activity");
          }},c.name))),

        !peak&&h("p",null,chart.id==="common"&&project!==null?"选择全部项目后可比较不同项目。":"当前范围暂无符合条件的记录"),
        chart.rows.slice(0,5).map(row=>{
          const name=projects?label(row.key)||"未分配项目":row.name;
          const selected=projects?project===row.key:topic?.kind===chart.id&&topic.key===row.key;
          const paths=row.paths?.map(label);
          const amount=row.count+" "+chart.unit;
          return h("button",{key:row.key,className:"pm-chart-row","aria-pressed":selected,
            title:row.paths?row.paths.join(" · "):projects?row.key||name:name+" · "+amount,
            onClick:()=>{
              if(projects) choose(selected?null:row.key);
              change("activity",projects||selected?null:{kind:chart.id,key:row.key});
            }},
            h("span",{className:"pm-chart-name"},name),
            paths?h("span",{className:"pm-chart-paths"},paths.slice(0,3).map((path,i)=>h("small",{key:i},path)),
              paths.length>3&&h("small",null,"+"+(paths.length-3))):
              h("span",{className:"pm-chart-track","aria-hidden":true},h("span",{style:{width:100*row.count/peak+"%"}})),
            h("span",{className:"pm-chart-count"},row.extra&&h("small",null,row.extra),amount));
        }));
    }

    function BoardDetails({title,heading,actions,warning,children}) {
      const [expanded,toggle]=useState(false);
      return h("div",{className:"pm-board-top"},
        h("div",{className:"dpm-row pm-between"},
          h("h2",null,title),
          h("div",{className:"dpm-row"},
            h("button",{className:"pm-disclosure","aria-expanded":expanded,onClick:()=>toggle(!expanded)},
              heading,warning>0&&h("span",{className:"pm-warning-count","aria-label":warning+" 个会话读取失败"},warning),
              h("span",{"aria-hidden":true},expanded?"⌃":"⌄")),
            actions)),
        expanded&&h("div",{className:"pm-board-details"},children));
    }

    function Metric({name,value}) {
      return h("div",{className:"pm-metric"},h("small",null,name),h("strong",null,value));
    }

    function Instructions({active,open,version,task}) {
      const [preview,review]=useState(null),[working,work]=useState(false),[notice,notify]=useState("");
      async function analyze(force,key) {
        work(true);notify("");
        try {
          if(key) {
            const status=await call("instructions-start",{force,key});
            task.started(status);
            review(null);
            change({kind:""});
          } else {
            const plan=await call("instructions-plan",{force});
            if(plan.total) review({...plan,force});
            else notify(plan.failed?"可读会话中没有待分析指令，部分会话读取失败。":"全库暂无待分析指令。");
          }
        } catch(e) {review(null);notify(e.message);}
        finally {work(false);}
      }
      const [filters,setFilters]=useState({agent:"",project:null,kind:"",query:"",offset:0,recent:false});
      const [text,type]=useState(""),[reload,refresh]=useState(0),[copied,mark]=useState("");
      const request=useRequest("instructions",active?filters:null,version+":"+reload+":"+task.inputProgress);
      const [last,save]=useState(null);
      useEffect(()=>{if(request.value) save(request.value);},[request.value]);
      const data=request.value||last;
      function change(patch) {setFilters({...filters,offset:0,...patch});mark("");}
      const label=projectLabels(data?.projects||[]);
      const busy=request.loading||data?.pending>0||data?.scan?.active;
      async function recheck(all) {
        try {
          notify("");
          await call("instructions-refresh",{all});
          refresh(n=>n+1);
        } catch(e) {notify(e.message);}
      }
      if(!active) return null;
      async function copy(g) {
        try {await navigator.clipboard.writeText(g.text);mark(g.id);}
        catch {mark("error");}
      }
      return h("section",{className:"pm-board pm-instructions"},
        h(BoardDetails,{title:"我的指令",heading:"分析详情",warning:data?.failed,
          actions:!preview&&h("button",{className:"dpm-primary",disabled:working||task.running,onClick:()=>analyze(false)},
            data?.hasAnalysis?"分析新增指令":"分析全库指令")},
          data&&h("div",{className:"pm-metrics"},
            h(Metric,{name:"会话",value:data.covered}),
            h(Metric,{name:filters.query?"匹配次数":"输入次数",value:data.total}),
            h(Metric,{name:"AI 已分析",value:data.analyzed+" / "+data.distinct}),
            h(Metric,{name:"本地分类",value:data.distinct-data.analyzed})),
          data?.failed>0&&h("div",{className:"dpm-row"},
            h("span",null,data.failed," 个会话读取失败",data.retained?"，其中 "+data.retained+" 个沿用上次结果":""),
            h("button",{className:"pm-link",onClick:()=>recheck(false)},"重试失败项")),
          h("div",{className:"dpm-row"},
            h("button",{onClick:()=>recheck(true)},"刷新"),
            !preview&&data?.hasAnalysis&&h("button",{disabled:working||task.running,onClick:()=>analyze(true)},"全量重分析"))),
        working&&h("small",{role:"status"},preview?"正在核对指令和模型…":"正在汇总指令…"),
        preview&&h("div",{className:"pm-progress-line"},
          preview.audit?h("p",null,"将 ",preview.count," 条尚未人工修改的候选和 ",preview.quotes," 段相关用户原话、每项最多 3 段初始任务摘录发给 ",preview.provider," / ",preview.model,"。原话每段最多 480 字，任务每段最多 240 字，可能计费。仅修订待确认项，保留历史。"):
          h("strong",null,preview.force?"全量重分析":"分析未完成指令"," · ",preview.total," 种 · ",preview.batches," 批"),
          preview.failed>0&&h("small",null,"跳过 ",preview.failed," 个读取失败的会话"),
          h("span",null,"将向 ",preview.provider," / ",preview.model," 发送全部项目和 Agent 中去重的用户输入，忽略当前筛选。每条最多 640 字符，长文本取首尾。可能产生费用。"),
          h("button",{disabled:working,onClick:()=>review(null)},"取消"),
          h("button",{className:"dpm-primary",disabled:working||task.running,onClick:()=>analyze(preview.force,preview.key)},"确认发送并后台分析")),
        notice&&h("small",{role:"status"},notice),
        h("form",{className:"dpm-row",onSubmit:e=>{e.preventDefault();change({query:text.trim(),kind:""});}},
          h("select",{"aria-label":"指令来源",value:filters.agent,onChange:e=>change({agent:e.target.value,kind:""})},
            h("option",{value:""},"全部 Agent"),data?.agents.map(id=>h("option",{key:id,value:id},sources[id]?.name||id))),
          h("select",{"aria-label":"指令项目",value:filters.project===null?"":String(data?.projects.indexOf(filters.project)),
            onChange:e=>change({project:e.target.value===""?null:data.projects[Number(e.target.value)],kind:""})},
            h("option",{value:""},"全部项目"),data?.projects.map((p,i)=>h("option",{key:p,value:i},label(p)||"未分配项目"))),
          h("input",{type:"search",placeholder:"搜索原话片段","aria-label":"搜索原话片段",value:text,onChange:e=>type(e.target.value)}),
          h("button",{type:"submit"},"搜索"),
          filters.query&&h("button",{type:"button",onClick:()=>{type("");change({query:"",kind:""});}},"清除搜索")),
        request.error&&h("span",{role:"alert"},request.error),
        busy&&!working&&!data?.covered&&h("small",{role:"status"},"正在整理指令…"),
        data&&h(React.Fragment,null,
          !filters.recent&&!data.offset&&data.items[0]?.count>1&&h("div",{className:"pm-progress-line pm-top-input"},
            h("small",null,"最常输入"),h("strong",null,data.items[0].text),h("small",null,data.items[0].count," 次")),
          data.kinds.length>0&&h("div",{className:"pm-chart"},
            h("strong",null,"指令类型"),
            h("div",{className:"pm-command-bars"},data.kinds.map(([kind,n])=>
              h("button",{key:kind,"aria-pressed":kind===filters.kind,onClick:()=>change({kind:kind===filters.kind?"":kind})},
                kind,h("span",{className:"pm-chart-track"},h("span",{style:{width:n*100/data.kinds[0][1]+"%"}})),n+" 次")))),
          h("div",{className:"dpm-row pm-between"},
            h("strong",null,filters.kind||"全部原话"," · ",data.unique," 种"),
            filters.kind&&h("button",{onClick:()=>change({kind:""})},"清除分类"),
            h("div",{className:"pm-chart-nav"},["最常输入","最近输入"].map((name,i)=>h("button",{key:name,
              "aria-pressed":filters.recent===!!i,onClick:()=>change({recent:!!i})},name)))),
          !busy&&!data.items.length&&h("p",null,"当前范围没有匹配的输入。"),
          copied==="error"&&h("small",{role:"alert"},"无法复制，请选中文本手动复制。"),
          h("div",null,data.items.map(g=>h("article",{key:g.id,className:"pm-command"},
            h("div",{className:"dpm-row pm-between"},
              g.intent&&h("strong",null,g.intent),
              h("small",{title:g.intent?"AI 分类":"本地分类"},g.kind," · ",g.count," 次"),
              !g.clipped&&h("button",{className:"pm-link",onClick:()=>copy(g)},copied===g.id?"已复制":"复制原话")),
            h("div",null,g.text,g.clipped?"…":""),
            h("details",null,h("summary",null,"查看来源 · ",g.sessions," 个会话",g.count>g.hits.length?"（最近 8 次）":""),
              g.hits.map(hit=>h("button",{key:JSON.stringify([hit.sessionId,hit.position]),className:"pm-context-hit",
                onClick:()=>open({...hit,full:true,title:g.text})},
                [boardDay(hit.at),sources[hit.source]?.name||hit.source,label(hit.project)||"未分配项目","#"+hit.position].join(" · "))))))),
          h(Pager,{offset:data.offset,total:data.unique,move:offset=>change({offset})})));
    }

    function Preferences({data,open,refresh,applyPreferenceChanges,running,go}) {
      const [busy,work]=useState(""),[notice,tell]=useState(""),[preview,review]=useState(null);
      const [bucket,switchBucket]=useState("待确认");
      const [filter,select]=useState("全部"),[category,choose]=useState("全部类别"),[draft,edit]=useState(null);
      const [project,pick]=useState(""),[format,type]=useState("USER.md"),[doc,show]=useState(null);
      const [exporting,expand]=useState(false);
      const [selection,setSelection]=useState([]);
      const categories=["沟通习惯","工作习惯","技术偏好","审美偏好","交付标准","行为边界"];
      const scopes=["全局","场景","项目"],durations=["长期","阶段性","临时"];
      const all=[...(data.findings||[])].reverse();
      const projects=[...new Set(all.filter(f=>f.scope==="项目").map(f=>f.refs[0].project))];
      const isVisible=(f,v)=>v==="全部"||f.status===v||f.scope===v||f.duration===v;
      const bucketOf=f=>["已停用","已替代"].includes(f.status)?"已归档":
        f.audit?.verdict==="证据不足"?"证据不足":f.duration==="临时"?"仅本次":f.status;
      const list=all.filter(f=>bucketOf(f)===bucket&&isVisible(f,filter)&&(category==="全部类别"||category===f.category));
      const disabled=!!busy||running;
      const eligible=bucket==="待确认"?list.filter(f=>f.status==="待确认"&&f.audit?.verdict!=="证据不足"):[];
      const selected=eligible.filter(f=>selection.some(i=>i.id===f.id&&i.revision===f.revision));
      const selectable=!disabled&&!draft&&!preview;
      function selectionItem(f) {
        return {id:f.id,revision:f.revision,
          replaceRevision:all.find(o=>o.id===f.related&&o.status==="已确认")?.revision};
      }
      function toggle(f,checked) {
        setSelection(old=>checked?[...old.filter(i=>i.id!==f.id),selectionItem(f)]:old.filter(i=>i.id!==f.id));
      }
      function bulkConfirm() {
        const items=selected.map(f=>selection.find(i=>i.id===f.id));
        const replacements=selected.filter(f=>all.some(o=>o.id===f.related&&o.status==="已确认"));
        if(replacements.length&&!window.confirm("确认 "+items.length+" 条偏好，其中 "+replacements.length+" 条将替代旧规则？")) return;
        execute("正在保存…",async()=>{
          const result=await call("preference-confirm-batch",{items});
          applyPreferenceChanges(result);
          setSelection([]);
          tell("已确认 "+items.length+" 条偏好。");
        });
      }
      function dropdown(label,value,values,fn) {
        return h("select",{"aria-label":label,disabled:!!draft&&["范围或期限","类别"].includes(label)&&values[0].startsWith("全部"),value,onChange:e=>fn(e.target.value)},values.map(v=>h("option",{key:v,value:v},v)));
      }
      async function execute(label,task) {
        work(label);tell("");show(null);
        try {await task();} catch(e){tell(e.message);void refresh();} finally {work("");}
      }
      function audit() {
        execute("正在核对原文…",async()=>{
          const p=await call("audit-preview");
          if(!p.count) return tell("没有未复核的原始候选。");
          review({...p,audit:true});
        });
      }
      function plan(force=false) {
        execute("正在核对原文…",async()=>{
          const p=await call("group-preview",{force});
          if(!p.count) return tell("暂无新增依据。可以先在记忆提炼页处理新会话。");
          review({...p,force});
        });
      }
      function run() {
        execute("模型正在对照偏好，请留在此页…",async()=>{
          review(null);
          if(preview.audit) {
            const result=await call("audit-run",{key:preview.key});
            tell("复核 "+result.count+" 条，其中 "+result.limited+" 条需限定范围或补充依据。");
            await refresh();
            return;
          }
          const r=await call("group-run",{key:preview.key,force:preview.force});
          switchBucket("待确认");select("全部");choose("全部类别");
          tell("已核对 "+r.count+" 条记忆，新增 "+r.added+" 条待确认偏好。"+(r.skipped?" 已跳过"+r.skipped+"。":""));
          await refresh();
        });
      }
      function change(f,action,other) {
        if(action==="删除"&&!window.confirm("删除这条偏好和修订历史？原始记忆会保留。")) return;
        execute("正在保存…",async()=>{
          const result=await call("preference-change",{id:f.id,revision:f.revision,action,
            fields:action==="编辑"?draft:undefined,replaceRevision:other?.revision});
          if(action==="编辑") {switchBucket(draft.duration==="临时"?"仅本次":"待确认");choose("全部类别");select("全部");}
          edit(null);review(null);tell(action==="编辑"?"修改已保存，请重新确认。":"已"+action+"。");
          applyPreferenceChanges(result);
          setSelection(old=>old.filter(i=>i.id!==f.id));
        });
      }
      function download() {
        const a=document.createElement("a");
        a.href=URL.createObjectURL(new Blob([doc.text],{type:"text/markdown;charset=utf-8"}));
        a.download=doc.name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);
      }
      function entry(f) {
        const other=all.find(o=>o.id===f.related&&o.status==="已确认");
        const button=(title,fn,primary=false)=>h("button",{disabled:disabled||!!draft&&draft.id!==f.id,className:primary?"dpm-primary":"",onClick:fn},title);
        const field=(k,label,values,maxLength)=>h("label",null,label,values?
          dropdown(label,draft[k],values,v=>edit({...draft,[k]:v})):
          h("input",{value:draft[k],maxLength,onChange:e=>edit({...draft,[k]:e.target.value})}));
        return h("article",{className:"pm-pref-card",key:f.id},
          h("div",{className:"dpm-row pm-between"},
            h("div",{className:"dpm-row"},
              eligible.includes(f)&&h("input",{type:"checkbox","aria-label":"选择 "+f.title,
                disabled:!selectable,checked:selected.includes(f),onChange:e=>toggle(f,e.target.checked)}),
              h("small",null,f.category," / ",f.scope,
                f.scope==="项目"?" / "+projectName(f.refs[0].project):""," / ",f.duration)),
            h("strong",null,f.status)),
          draft?.id===f.id?h("div",{className:"pm-pref-edit"},
            field("title","标题",null,60),field("text","下次怎么做",null,300),
            field("when","适用条件",null,160),field("except","例外",null,160),
            h("div",{className:"dpm-row"},field("category","类别",categories),field("scope","范围",scopes),field("duration","期限",durations)),
            h("div",{className:"dpm-row"},button("保存修改",()=>change(f,"编辑"),true),button("取消",()=>edit(null)))):
          h(React.Fragment,null,h("h3",null,f.title),h("p",null,f.text),
            h("p",null,h("small",null,"适用　"),f.when),h("p",null,h("small",null,"例外　"),f.except),
            f.audit&&h("p",null,h("small",null,"原话复核　"),f.audit.verdict," · ",f.audit.reason,f.audit.verdict==="证据不足"?" 请核实并编辑，或停用。":""),
            other&&h("p",null,"确认将替代「",other.title,"」　",other.text),
            h("div",{className:"dpm-row"},
              f.status==="待确认"&&!(f.audit?.verdict==="证据不足")&&button(other?"确认并替代":"确认",()=>change(f,"确认",other),true),
              button("编辑",()=>edit(f)),
              ["已停用","已替代"].includes(f.status)?button("恢复待确认",()=>change(f,"恢复")):button("停用",()=>change(f,"停用")),
              button("删除",()=>change(f,"删除")))),
          h("details",null,h("summary",null,f.signal," · ",new Set(f.refs.map(r=>r.sessionId)).size," 个会话 · 查看依据"),
            f.refs.map((r,i)=>h("div",{key:i},h("button",{className:"pm-link",onClick:()=>open({...r,full:true})},
              day(r.at)," · ",r.title||"查看原文"," ↗"),h("p",null,r.basis," · ",r.detail)))),
          !!f.history.length&&h("details",null,h("summary",null,"修订记录 · ",f.history.length),
            [...f.history].reverse().map((v,i)=>h("p",{key:i},day(v.at)," · ",v.status," · ",v.scope," · ",v.duration," · ",v.title,"　",v.text,"（",v.when,"，",v.except,"）",v.audit?.reason))));
      }
      return h("section",{className:"pm-pref"},
        h("div",{className:"dpm-row pm-between"},h("h2",null,"个人偏好"),
          h("div",{className:"dpm-row"},h("button",{disabled,onClick:()=>{expand(!exporting);show(null);}},exporting?"收起导出":"导出指南"),
            all.some(f=>(!f.revision||f.revision===1&&f.audit&&!f.audit.version)&&f.status==="待确认")&&h("button",{disabled:disabled||!!preview||!!draft,onClick:audit},"复核原话"),
            !!data.reviewed&&h("button",{disabled:disabled||!!preview||!!draft,onClick:()=>plan(true)},"重新核对全库"),
            h("button",{disabled:disabled||!!preview||!!draft,className:"dpm-primary",onClick:()=>plan()},data.reviewed?"提炼新增":"提炼偏好"))),
        h("small",null,"已核对 ",data.reviewed||0," 条记忆 · 仅导出已确认的非临时偏好，不会自动修改 Agent 设置。"),
        (busy||notice)&&h("p",{role:"status"},busy||notice),
        preview&&h("div",{className:"pm-pref-card"},
          preview.audit?h("p",null,"将 ",preview.count," 条尚未人工修改的候选和 ",preview.quotes," 段相关用户原话、每项最多 3 段初始任务摘录发给 ",preview.provider," / ",preview.model,"。原话每段最多 480 字，任务每段最多 240 字，可能计费。仅修订待确认项，保留历史。"):
          h("strong",null,preview.force?"重新核对 ":"核对新增 ",preview.count," 条依据 · ",preview.batches," 批"),
          !preview.audit&&h("p",null,"将记忆标题、详情、日期、依据类型、临时编号、",preview.context," 条次参考记忆与已有偏好发送给 ",preview.provider," / ",preview.model,"。可能包含原文片段并产生费用。"),
          h("div",{className:"dpm-row"},h("button",{onClick:()=>review(null)},"取消"),h("button",{className:"dpm-primary",onClick:run},preview.audit?"确认复核":"确认提炼"))),
        exporting&&h("div",{className:"pm-pref-card"},
          h("div",{className:"dpm-row"},dropdown("文件格式",format,["USER.md","AGENTS.md","CLAUDE.md"],v=>{type(v);show(null);}),
            h("select",{"aria-label":"导出项目",value:project,onChange:e=>{pick(e.target.value);show(null);}},
              h("option",{value:""},"全局与场景偏好"),projects.map(p=>h("option",{key:p,value:p},"额外包含 "+p))),
            h("button",{disabled,onClick:()=>execute("生成中…",async()=>show(await call("preference-guide",{project,format})))},"预览指南")),
          doc&&h("pre",{style:{whiteSpace:"pre-wrap"}},doc.text),doc&&h("button",{onClick:download},"下载 "+doc.name)),
        h("div",{className:"dpm-row"},["待确认","已确认","仅本次","证据不足","已归档"].map(b=>
          h("button",{key:b,"aria-pressed":bucket===b,disabled:!!draft,onClick:()=>{switchBucket(b);choose("全部类别");select("全部");setSelection([]);}},
            b," ",all.filter(f=>bucketOf(f)===b).length))),
        h("div",{className:"dpm-row"},dropdown("类别",category,["全部类别",...categories],v=>{choose(v);setSelection([]);}),
          dropdown("范围或期限",filter,["全部",...scopes,...durations],v=>{select(v);setSelection([]);}),
          h("small",null,list.length," 条")),
        !!eligible.length&&h("div",{className:"dpm-row pm-between"},
          h("label",{className:"dpm-row"},h("input",{type:"checkbox",disabled:!selectable,
            checked:selected.length===eligible.length,onChange:e=>setSelection(e.target.checked?eligible.map(selectionItem):[])}),"全选当前列表"),
          h("small",null,"已选 "+selected.length+" 条"),
          h("button",{className:"dpm-primary",disabled:!selectable||!selected.length,onClick:bulkConfirm},"批量确认")),
        list.map(entry),
        !list.length&&h("p",null,all.length?"当前筛选下没有偏好。":"先从已提炼的记忆中识别偏好，逐条核对后再导出。"),
        !!data.requests?.length&&h("details",null,h("summary",null,"尚未归纳的单次要求 · ",data.requests.length),
          data.requests.map((r,i)=>h("p",{key:i},h("button",{className:"pm-link",onClick:()=>open({...r,full:true})},r.label," ↗")))),
        h("button",{className:"pm-link",onClick:go},"查看记忆提炼 →"));
    }

    function ExtractionBoard({active,preferences,go,version,scanRevision,running,open,extract}) {
      const request=useDistillation(active,version,scanRevision);
      const refresh=request.refresh;
      const [project,choose]=useState(null), [agent,select]=useState("");
      const [span,setSpan]=useState(28);
      const [chart,pickChart]=useState(null);
      const [tab,switchTab]=useState("activity"), [topic,filter]=useState(null);
      const [limit,more]=useState(15);
      const data=request.value;
      const snapshot=React.useMemo(()=>{
        if(!data) return null;
        const rows=data.rows.filter(r=>r.status!=="empty"&&r.status!=="checking");
        const scoped=rows.filter(r=>(project===null||r.project===project)&&(!agent||agent===r.source));
        const stats=boardStats(scoped);
        const projects=new Map();
        for(const row of rows) if(row.summary&&(!agent||agent===row.source))
          projects.set(row.project,(projects.get(row.project)||0)+1);
        return {rows,scoped,stats,charts:chartRows(stats,projects)};
      },[data?.rows,project,agent]);
      const atlas=React.useMemo(()=>atlasData(snapshot?.stats.sessions||[],span),[snapshot,span]);
      const tags=atlas.tags;
      const target=topic?.kind==="tags"?tags.find(g=>g.key===topic.key):null;
      const focus=(topic?.focus?tags.find(g=>g.key===topic.focus):target)||tags.find(g=>g.word!=="未归类")||tags[0];
      const links=React.useMemo(()=>tagLinks(tags,focus),[tags,focus]);
      if(!active) return null;
      if(!data) return h("div",{className:"dpm-row",role:"status"},request.error||"正在核对提炼记录…",
        request.error&&h("button",{onClick:refresh},"重试"));
      const {rows,scoped,stats}=snapshot;
      if(preferences) return h(Preferences,{data,open,refresh,applyPreferenceChanges:request.applyPreferenceChanges,running,go:()=>go("distill")});
      const available=data.rows.filter(r=>r.status!=="empty");
      const ignored=data.rows.length-available.length;
      const names=[...new Set(available.map(r=>r.source))].sort();
      const paths=[...new Set(available.map(r=>r.project))].sort();
      if(project!==null&&!paths.includes(project)) paths.push(project);
      if(agent&&!names.includes(agent)) names.push(agent);
      const label=projectLabels(paths);
      const complete=list=>list.filter(r=>r.status==="done").length;
      const done=complete(rows);
      const last=rows.reduce((latest,r)=>Math.max(latest,boardTime(r.extractedAt)),0);
      const waiting=scoped.filter(r=>r.status!=="done").sort((a,b)=>boardTime(b.at)-boardTime(a.at));
      const failedIds=waiting.filter(r=>r.failure).map(r=>r.sessionId);
      const empty=scoped.filter(r=>r.status==="done"&&!r.summary);
      function change(next,tag=null) {switchTab(next);filter(tag);more(15);}
      let current=topic?.kind==="tags"?target:topic&&stats[topic.kind].find(g=>g.key===topic.key);
      if(topic?.focus) current=focus?.key===topic.focus&&links.find(g=>g.key===topic.key);
      if(target&&topic.cell!=null) {
        const all=target.cells[topic.cell];
        current=all.size?{...target,all,word:target.word+" · "+atlas.ranges[topic.cell].title}:null;
      }
      const activeTab=current?"activity":tab;
      const buttons=[["activity","会话总结",stats.sessions.length],["results","成果条目",stats.achievements.length],
        ["extracted","提炼记录",stats.sessions.length+empty.length],["waiting","待处理",waiting.length]];
      const partial=waiting.filter(r=>r.status==="partial").length;
      const unavailable=waiting.filter(r=>r.status==="unavailable").length;
      let feed=stats.sessions;
      if(current) feed=feed.filter(r=>(topic.kind==="hot"?current.week:current.all).has(r.sessionId));
      else if(activeTab==="results") feed=stats.achievements;
      else if(activeTab==="waiting") feed=waiting;
      else if(activeTab==="extracted") feed=[...feed,...empty].sort((a,b)=>boardTime(b.extractedAt)-boardTime(a.extractedAt));
      function entry(value) {
        const row=value.row||value;
        const title=label(row.project)||"未分配项目";
        const meta=[sources[row.source]?.name||row.source,title];
        if(value.item) {
          const item=value.item;
          return h("button",{key:row.sessionId+item.id,className:"pm-context-hit",
            onClick:()=>open({sessionId:row.sessionId,title:row.title,full:true,position:item.refs[0]})},
            h("small",null,[boardDay(item.at),...meta,item.basis,item.conflictsWith?"有冲突":""].filter(Boolean).join(" · ")),
            h("strong",null,item.title),h("span",null,item.detail));
        }
        if(activeTab==="waiting"||!row.summary) {
          const state={pending:"未提炼",partial:"有未处理消息",unavailable:"读取失败",done:"已处理 · 未生成总结"}[row.status];
          return h("div",{className:"pm-board-wait dpm-row pm-between",key:row.sessionId},
            h("div",null,h("small",null,meta.join(" · ")," · ",state),
              h("button",{className:"pm-link",onClick:()=>open({sessionId:row.sessionId,full:true,title:row.title})},
                row.title||row.sessionId),
              row.failure&&h("small",{className:"dpm-error"},"失败 ",row.attempts," 次 · ",new Date(row.failureAt).toLocaleString("zh-CN")," · ",row.failure)),
            row.status!=="done"&&h("button",{disabled:running,onClick:()=>extract({id:row.sessionId})},row.failure?"重试":"单独提炼"));
        }
        const matched=i=>topic?.kind==="repeated"?
          i.groupAction!==null&&i.action&&keywordKey(i.groupAction||i.action)===current.key&&i.basis!=="待核实"&&!i.conflictsWith&&boardTime(i.at):
          [i.groupTopic,...i.keywords].some(k=>k&&keywordKey(k)===current?.key)&&(topic?.kind!=="hot"||stats.recent(i.at));
        const shown=current&&topic.kind!=="tags"?{...row,items:row.items.filter(matched)}:row;
        const stamp=activeTab==="extracted"?(row.extractedAt?"提炼于 "+boardDay(row.extractedAt):"提炼时间未知"):boardDay(row.at);
        return h(MemoryResult,{key:row.sessionId,row:shown,retag:running?null:()=>extract({id:row.sessionId}),open,highlight:current?.word||"",label:title,
          stamp:stamp+" · "+shown.items.length+" 条"+(current?"相关":"")+"记忆"+(row.status==="partial"?" · 未提炼完":"")});
      }
      return h("section",{className:"pm-board"},
        h(BoardDetails,{title:"记忆提炼",heading:"提炼详情",
          actions:h(React.Fragment,null,
            h("button",{onClick:()=>go("preferences")},"个人偏好"),
            h("button",{className:"dpm-primary",disabled:running||!rows.length||!!request.busy,onClick:()=>extract({})},
            data.incremental?"提炼全库增量":"开始全库提炼"))},
          h("div",{className:"dpm-row pm-between"},
            h("strong",null,"已提炼 ",done," / ",rows.length," 个会话"),
            last>0&&h("small",null,"上次提炼 ",new Date(last).toLocaleString("zh-CN"))),
          h("div",{className:"pm-metrics"},names.map(n=>{
            const subset=rows.filter(r=>r.source===n);
            return h(Metric,{key:n,name:sources[n]?.name||n,value:complete(subset)+" / "+subset.length});
          }),ignored>0&&h(Metric,{name:"空会话",value:ignored})),
          h("div",{className:"dpm-row"},h("button",{onClick:refresh,disabled:!!request.busy},"刷新"),
            h("small",null,data.incremental?"增量提炼覆盖近 30 天":"首次提炼覆盖全部历史"))),
        request.error&&h("small",{role:"alert",className:"dpm-error"},"更新失败，保留上次结果。",request.error),
        request.busy&&h("small",{role:"status"},"正在更新会话…"),
        h("div",{className:"dpm-row pm-between"},
          h("div",{className:"dpm-row"},
            h("select",{"aria-label":"按项目查看",value:project===null?"":String(paths.indexOf(project)),
              onChange:e=>{choose(e.target.value===""?null:paths[Number(e.target.value)]);change("activity");}},
              h("option",{value:""},"全部项目"),paths.map((p,i)=>h("option",{key:p,value:i},label(p)||"未分配项目"))),
            h("select",{"aria-label":"按 Agent 查看",value:agent,onChange:e=>{select(e.target.value);change("activity");}},
              h("option",{value:""},"全部 Agent"),names.map(n=>h("option",{key:n,value:n},sources[n]?.name||n)))),
          (project!==null||agent)&&h("small",null,"已提炼 ",complete(scoped)," / ",scoped.length)),
        stats.sessions.length>0&&h(TagAtlas,{atlas,span,setSpan,topic,current,change,focus,links}),
        h(BoardChart,{charts:snapshot.charts,kind:chart,pick:pickChart,label,project,choose,topic,change}),
        h("div",{className:"dpm-row pm-board-tabs"},buttons.map(([id,text,n])=>h("button",{key:id,
          "aria-pressed":!current&&activeTab===id,onClick:()=>change(id)},text," ",n,id==="results"?" 条":" 个"))),
        current&&h("div",{className:"dpm-row"},h("strong",null,current.word," · ",feed.length," 个会话"),
          h("small",null,topic.kind==="tags"?"按会话标签筛选":"展开仅显示相关记忆"),h("button",{className:"pm-link",onClick:()=>change("activity")},"清除筛选")),
        !current&&activeTab==="activity"&&h("small",null,
          Object.entries(stats.counts).map(([kind,n])=>kind+" "+n+" 条").join(" · ")),
        !current&&activeTab==="results"&&h("small",null,"来自 ",new Set(stats.achievements.map(a=>a.row.sessionId)).size,
          " 个会话"),
        !current&&activeTab==="extracted"&&h("small",null,"按提炼时间排序 · 有总结 ",stats.sessions.length,
          " 个 · 未生成总结 ",empty.length," 个"),
        !current&&activeTab==="waiting"&&h("div",{className:"dpm-row pm-between"},
          h("small",null,"未提炼 ",waiting.length-partial-unavailable," 个 · 有新消息或未完成 ",partial," 个 · 读取失败 ",unavailable," 个"),
          failedIds.length>0&&h("button",{disabled:running||!!request.busy||!!request.error,
            onClick:()=>extract({queue:{ids:failedIds,project,agent,retry:true}})},"仅重试失败项（",failedIds.length,"）"),
          h("button",{className:"dpm-primary",disabled:running||!waiting.length||!!request.busy||!!request.error,
            onClick:()=>extract({queue:{ids:waiting.map(r=>r.sessionId),project,agent}})},
            "批量提炼待处理（",waiting.length,"）")),
        h("div",{className:"pm-board-feed"},feed.slice(0,limit).map(entry),
          !feed.length&&h("p",null,(data.checking||data.scanning)?"当前范围还没有已核对的记录。":!rows.length?"暂无会话，请先检查会话来源。":activeTab==="activity"&&waiting.length?
            "还没有会话总结。可以从「待处理」选择一条会话试提炼。":"当前范围没有相关记录。"),
          feed.length>limit&&h("button",{className:"pm-link",onClick:()=>more(limit+15)},"查看更多")));
    }

    function useDistillTask() {
      const [task,show]=useState(null);
      const [hidden,dismiss]=useState(null);
      const [error,report]=useState("");
      const [revision,update]=useState(0);
      const last=useRef(null);
      const generation=useRef(0);
      function accept(next) {
        const previous=last.current;
        last.current=next;
        if(JSON.stringify(previous)!==JSON.stringify(next)) show(next);
        report("");
        if(previous && (previous.id!==next?.id || previous.running&&!next?.running)) update(n=>n+1);
      }
      useEffect(()=>{
        let disposed=false,timer;
        async function check() {
          const seq=++generation.current;
          clearTimeout(timer);
          try {
            const result=await call("distill-status");
            if(!disposed && seq===generation.current) accept(result);
          } catch {
            if(!disposed && seq===generation.current && last.current?.running) report("进度暂时不可用，正在重连…");
          }
          if(!disposed && seq===generation.current && last.current?.running) timer=setTimeout(check,1000);
        }
        check();
        window.addEventListener("focus",check);
        return ()=>{disposed=true;clearTimeout(timer);window.removeEventListener("focus",check);};
      },[task?.id,task?.running]);
      async function stop() {
        try { await call("distill-stop",{id:task.id}); }
        catch(e) {report(e.message);}
      }
      function started(result) {
        generation.current++;
        accept(result);
      }
      const done=task?task.processed+task.skipped+task.failed:0;
      const action=task?.type==="instructions"?"指令分析":"提炼";
      const outcome=task?.stopped?"已停止":task?.failed||task?.error?(task.processed?"部分完成":"失败"):"完成";
      const bar=task&&task.id!==hidden&&h("div",{className:"pm-task-progress dpm-row pm-between"},
        h("div",{role:"status"},task.running?"后台"+action+" "+done+" / "+task.total:action+outcome,
          task.running&&task.type==="instructions"&&task.batch&&
            " · "+task.model+" · 第 "+task.batch+" / "+task.batches+" 批 · "+task.stage,
          !task.running&&" · 成功 "+task.processed+" 个 · 跳过 "+task.skipped+" 个",
          task.failed>0&&" · 失败 "+task.failed+" 个",
          (error||task.error)&&h("small",null," ",error||task.error)),
        task.running?h("button",{onClick:stop,disabled:!!task.stopping},task.stopping?"正在停止…":"停止"+action):
          h("button",{onClick:()=>dismiss(task.id)},"收起"));
      return {running:!!task?.running,started,revision,bar,inputProgress:task?.type==="instructions"?task.processed:0};
    }

    function DistillDialog({id,queue,close,started}) {
      const dialog=useRef(null);
      const plan=useRequest(queue?"distill-pending-plan":"distill-plan",queue||{id});
      const [error,report]=useState("");
      const [busy,run]=useState(false);
      useEffect(()=>{dialog.current.showModal();},[]);
      async function start() {
        run(true);
        try {
          const result=await call("distill-start",{key:plan.value.key});
          started(result);
          close();
        } catch(e) {
          // A dropped response may hide an accepted run. Never resubmit it automatically.
          const current=await call("distill-status").catch(()=>null);
          if(current?.running) {started(current);close();return;}
          report(e.message);
          run(false);
        }
      }
      const p=plan.value;
      return h("dialog",{className:"dpm-dialog",ref:dialog,onCancel:e=>{if(busy)e.preventDefault();},onClose:close,"aria-label":"提炼搜索摘要"},
        h("h2",null,queue?.retry?"重试失败会话":queue?"批量提炼待处理会话":id?"提炼此会话":"提炼搜索摘要"),
        queue&&h("p",null,queue.project===null?"全部项目":queue.project||"未分配项目"," · ",sources[queue.agent]?.name||"全部 Agent",
          queue.retry?"。仅重试当前筛选下失败的会话，不限日期，已完成的会话会跳过。":"。仅处理当前筛选下的全部待处理会话，包括未展开的记录。不限日期，已完成的会话会跳过。"),
        p?h("p",null,queue?null:id?"仅处理当前会话。旧摘要缺少标签时会重新发送该会话全文。":p.recent?"仅检查最近 30 天有新消息的会话。":"首次全量处理历史会话，已完成的部分将跳过。",
          "将检查 ",p.ids.length," 个会话。待提炼的原文、相关上下文和同项目标签及别名会发给 ",p.provider," / ",p.name,"，长会话可能多次调用并计费。发送前会掩码可识别的凭据，仍请核对敏感内容。"):
          h("p",null,plan.error||"正在查看会话范围…"),
        error&&h("p",{role:"alert"},error),
        h("small",null,"确认后将在 DSH 后台运行，可切换页面。退出 DSH 会中断任务，已保存的进度保留。"),
        h("div",{className:"dpm-row"},
          h("button",{disabled:busy,onClick:close},"取消"),
          p&&h("button",{disabled:busy,onClick:start},busy?"正在启动…":"确认发送并后台提炼")));
    }

    function MemoryResult({row,open,highlight,label,stamp,retag}) {
      const [expanded,toggle]=useState(false);
      const groups=new Map();
      const terms=highlight.toLowerCase().split(/\s+/).filter(Boolean);
      const matches=text=>terms.some(term=>text.toLowerCase().includes(term));
      function body(item) {
        const hint=!matches(item.detail) && [item.title,item.action,...item.questions,...item.keywords].filter(Boolean).find(matches);
        return h(React.Fragment,null,h(Highlight,{query:highlight,text:item.detail}),
          hint&&h("small",{className:"pm-match-hint"},"匹配 · ",h(Highlight,{query:highlight,text:hint})));
      }
      for(const item of row.items) {
        if(!groups.has(item.kind)) groups.set(item.kind,[]);
        groups.get(item.kind).push(item);
      }
      const read=position=>open({sessionId:row.sessionId,title:row.title,position,highlight,full:true});
      return h("article",{className:"pm-session-summary"},
        h("button",{className:"pm-context-hit","aria-expanded":expanded,onClick:()=>toggle(!expanded)},
          h("span",{className:"dpm-row"},sources[row.source]?h(Source,{id:row.source}):row.source,
            h("small",null,stamp),h("small",{title:row.project},label||"未分配项目"),
            row.tags?.filter(t=>!highlight||[t.name,...t.aliases].some(matches)).slice(0,3).map(t=>
              h("small",{key:t.name,className:"pm-tag"},h(Highlight,{text:t.name,query:highlight}))),
            h("span",{"aria-hidden":true,className:"pm-chevron"},expanded?"⌃":"⌄")),
          h("strong",null,h(Highlight,{query:highlight,text:row.summary})),
          row.turns.length>0&&h("small",{className:"pm-raw-hit"},h(Highlight,{query:highlight,text:row.turns[0].text}))),
        expanded&&h("div",{className:"pm-summary-body"},
          row.tags?h("section",null,h("strong",null,"标签"),
            h("div",{className:"dpm-row"},row.tags.map(t=>h("span",{key:t.name,className:"pm-tag"},
              h(Highlight,{text:[t.name,...t.aliases.filter(matches)].join(" · "),query:highlight}),
              t.refs.map(n=>h("button",{className:"pm-link",key:n,onClick:()=>read(n),"aria-label":t.name+" 出处 #"+n},"#"+n)))))) :
            retag&&h("button",{className:"pm-link",onClick:retag},"未归类 · 重新提炼此会话以补充标签"),
          row.turns.length>0&&h("button",{className:"pm-link",onClick:()=>read(row.position)},"查看匹配原文 #"+row.position),
          [...groups].map(([kind,items])=>h("section",{key:kind},h("strong",null,kind),
            items.map(item=>h("div",{key:item.id,className:"pm-memo-line"},
              h("button",{className:"pm-memo-detail",onClick:()=>read(item.refs[0]),title:"定位原文"},
                body(item)),
              h("small",null,item.basis,item.conflictsWith?" · 有冲突":""),
              item.refs.map(n=>h("button",{className:"pm-link",key:n,onClick:()=>read(n),"aria-label":"查看原文 #"+n},"#"+n)))))),
          h("button",{className:"pm-link",onClick:()=>read()},"查看完整会话（"+row.count+" 条消息） →")));
    }

    function SessionDialog({citation,close}) {
      const dialog=useRef(null);
      const [page,move]=useState({position:citation.position});
      const result=useRequest("open",{id:citation.sessionId,...page});
      const data=result.value;
      useEffect(()=>{dialog.current.showModal();},[]);
      useEffect(()=>{
        if(!data) return;
        dialog.current.scrollTop=0;
        const hit=dialog.current.querySelector("[data-hit=true]");
        (hit?.querySelector("mark")||hit)?.scrollIntoView({block:"center"});
      },[data]);
      return h("dialog",{className:"dpm-dialog pm-session",ref:dialog,onClose:close,"aria-label":"完整会话"},
        h("div",{className:"dpm-row dpm-dialog-head"},h("button",{onClick:close},"返回"),
          data&&h(Pager,{offset:data.offset,total:data.messages,move:offset=>move({offset})})),
        h("h2",null,data?.title||citation.title),
        result.error||(!data?"读取中…":data.rows.map(m=>h("section",{key:m.position,className:"dpm-message","data-hit":m.position===citation.position},
          h("strong",null,m.role==="user"?"你":"助手"," #",m.position),
          h("div",{className:"dpm-message-text"},h(Highlight,{text:m.text,query:citation.highlight}),m.clipped&&"…")))),
        data&&h(Pager,{offset:data.offset,total:data.messages,move:offset=>move({offset})}));
    }

    function ContextTimeline({text,open,projects:available}) {
      const [project,choose]=useState("");
      const [limit,more]=useState(20);
      const request=useRequest("qa-context",{query:text,timeline:true,project});
      const data=request.value;
      if(!data) return h("div",{className:"dpm-row"},h("small",{role:"status"},request.error||"正在查找更早的记录…"),
        project && h("button",{className:"pm-link",onClick:()=>choose("")},"返回全部项目"));
      const projects=[...new Set([...available,...data.events.map(e=>e.project)])];
      const label=projectLabels(projects);
      const events=data.events.filter(e=>!project||e.project===project);
      const names=[...new Set(events.map(e=>sources[e.source]?.name||e.source))];
      const stamp=e=>{
        const date=new Date(e.at);
        if(!Number.isFinite(date.getTime())) return "时间未知";
        return (e.estimated?"会话时间 ":"")+date.toLocaleString("zh-CN",{
          year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false
        });
      };
      return h("div",{className:"pm-history-line"},
        h("div",{className:"dpm-row pm-between"},
          h("small",{role:"status"},events.length?"从早到晚 · "+events.length+" 段 · "+names.join("、"):"没有匹配记录"),
          projects.length>1 && h("select",{"aria-label":"时间线项目",value:project,onChange:e=>{choose(e.target.value);more(20);}},
            h("option",{value:""},"全部项目"),
            projects.filter(Boolean).map(p=>h("option",{key:p,value:p},label(p))))),
        data.partial && events.length>0 && h("small",null,"仅部分关键词匹配，请核对原文。"),
        (data.clipped||data.unread>0||data.failed>0) && h("small",null,
          [data.clipped?"长会话仅展示较早和较晚的匹配":null,
           data.unread?data.unread+" 个候选会话未读":null,
           data.failed?data.failed+" 个会话读取失败":null].filter(Boolean).join(" · ")),
        events.slice(0,limit).map(e=>e.summary?h(MemoryResult,{key:e.sessionId,row:e,open,highlight:data.tokens.join(" "),
          label:label(e.project),stamp:stamp(e)}):h("button",{className:"pm-context-hit",key:JSON.stringify([e.sessionId,e.position]),
          onClick:()=>open({sessionId:e.sessionId,position:e.position,title:e.title,highlight:data.tokens.join(" ")}),
          title:"查看原文及前后消息"},
          h("span",{className:"dpm-row"},sources[e.source]?h(Source,{id:e.source}):e.source,h("small",null,stamp(e)),
            h("small",{title:e.project},e.project?label(e.project):"未分配项目")),
          h("span",{className:"pm-context-head"},h("strong",null,e.title)),
          h(ContextTurns,{turns:e.turns,highlight:data.tokens.join(" ")}))),
        events.length>limit && h("button",{className:"pm-link",onClick:()=>more(limit+20)},"显示接下来的记录"));
    }
    function ContextTurns({turns,highlight}) {
      return turns.map((m,i)=>h("span",{key:i,className:"pm-context-turn"},
        h("small",null,m.role==="user"?"你":"助手"),h("span",null,h(Highlight,{text:m.text,query:highlight}))));
    }

    function ContextSearch({open,overview,showSources,revision}) {
      const [query,edit]=useState(""),[committed,commit]=useState("");
      const [timeline,showTimeline]=useState(false);
      const cache=useRef([]);
      const composing=useRef(false);
      const text=committed.trim();
      const active=!!text;
      const request=useRequest("qa-context",active && {query:text},overview.overall+":"+!!overview.scan?.active+":"+revision);
      useEffect(()=>{
        if(!request.value?.matches.length) return;
        cache.current=[{text,at:Date.now(),matches:request.value.matches},
          ...cache.current.filter(e=>e.text!==text).slice(0,7)];
      },[request.value]);
      const result=active && (request.value || (request.loading && instantMatches(cache.current,text)));
      const empty=!overview.overall&&!overview.scan?.active;
      function navigate(e) {
        if(composing.current || e.nativeEvent?.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
        const root=e.currentTarget;
        const field=root.querySelector("input");
        if(e.key==="Escape" && e.target!==field) {e.preventDefault();field?.focus();return;}
        if(e.target.tagName==="SELECT" || !["ArrowDown","ArrowUp","Enter"].includes(e.key)) return;
        if(e.key==="Enter" && e.target!==field) return;
        const items=[...root.querySelectorAll(".pm-context-hit,summary")].filter(el=>el.getClientRects().length);
        if(!items.length) return;
        e.preventDefault();
        if(e.key==="Enter") {items[0].click();return;}
        const i=items.indexOf(e.target);
        if(e.key==="ArrowUp") (i===0?field:items[i<0?items.length-1:i-1])?.focus();
        else items[Math.min(i+1,items.length-1)].focus();
      }
      function excerpt(row,hit,lead) {
        const highlight=result.tokens.join(" ");
        return h("button",{key:hit.position,className:"pm-context-hit",
          onClick:()=>open({sessionId:row.sessionId,position:hit.position,title:row.title,highlight}),
          title:"查看原文及前后消息","aria-label":"查看上下文 · "+row.title+" #"+hit.position},
          h("span",{className:"pm-context-head"},lead?h("strong",null,row.title):h("small",null,"#"+hit.position),
            h("small",null,sources[row.source]?.name||row.source," · ",day(hit.at))),
          h(ContextTurns,{turns:hit.turns,highlight}));
      }
      return h("section",{className:"pm-context-search",onKeyDown:navigate},
        h("h2",null,"搜索过去的对话"),
        empty ? h("button",{onClick:showSources},"检查会话来源") :
        h("form",{role:"search",onSubmit:e=>e.preventDefault()},
          h("input",{type:"search",value:query,maxLength:240,"aria-label":"搜索过去的对话",
            placeholder:"输入关键词，例如「插件」或「文章发布」",title:"空格分隔关键词，方向键选择，回车查看",
            onCompositionStart:()=>{composing.current=true;},
            onCompositionEnd:e=>{composing.current=false;showTimeline(false);commit(e.currentTarget.value);},
            onChange:e=>{
              edit(e.target.value);showTimeline(false);
              if(!composing.current && !e.nativeEvent?.isComposing) commit(e.target.value);
            }})),
        text && h("div",{className:"dpm-row pm-between"},
          h("small",{role:"status"},timeline?"相关时间线":request.error || (!result?"正在查找…":
            !result.matches.length?(result.failed?"部分会话读取失败，暂未找到匹配。":"没找到相关对话，试试更短的关键词。"):
            (result.partial?"部分关键词匹配":"相关对话")+(result.failed?" · 部分会话读取失败":""))),
          (timeline||result?.matches?.length>0) && h("button",{className:"pm-link",onClick:()=>showTimeline(!timeline)},
            timeline?"返回匹配结果":"查看时间线")),
        timeline ? h(ContextTimeline,{key:text,text,open,projects:overview.projects||[]}) : result && result.matches.map(row=>row.summary?
          h(MemoryResult,{key:text+":"+row.sessionId,row,open,highlight:result.tokens.join(" "),
            label:projectName(row.project),stamp:day(row.at)}):h("article",{key:text+":"+row.sessionId},
          excerpt(row,row,true),
          !!row.more?.length && h("details",null,
            h("summary",null,"同一会话还有 "+row.more.length+" 段相关对话"),
            row.more.map(hit=>excerpt(row,hit,false))))));
    }

    function AskHistory({open,projects,browse,create,returnAnswer,overview,showSources}) {
      const previous=returnAnswer.current;
      const [focus,pick]=useState(previous?.focus||0),[follow,ask]=useState(previous?.follow||"");
      const [notice,notify]=useState("");
      const [query,edit]=useState(returnAnswer.current?.query||""),[project,choose]=useState(returnAnswer.current?.project||"");
      const [local,setLocal]=useState(previous?.local||null),[job,setJob]=useState(returnAnswer.current?.job||null),[keep,select]=useState([]);
      const [busy,status]=useState(""),[error,report]=useState("");
      const active=useRef(null),ticket=useRef("");
      function stop() {
        active.current?.abort();
        active.current=null;
        if (ticket.current) call("qa-cancel",{id:ticket.current}).catch(()=>{});
        ticket.current="";
      }
      useEffect(()=>{ returnAnswer.current=null; return stop; },[]);
      function clear(all=true) {
        stop(); setJob(null); report(""); status(""); select([]);
        if (all) {setLocal(null);pick(0);ask("");notify("");}
      }
      async function run(op,options={}) {
        if (active.current) return;
        const controller=active.current=new AbortController();
        report("");
        status({"qa-local":"正在查找本地记录","qa-start":"正在准备请求","qa-plan":"正在规划并检索原文",
          "qa-answer":"正在核对证据并回答"}[op]);
        try {
          const args=job?.ticket ? {id:job.id,ticket:job.ticket,keep} : {query:query.trim(),project,...options};
          const value=await call(op,args,controller.signal);
          if (controller.signal.aborted) return;
          if (op==="qa-local") setLocal(value);
          else {
            ticket.current=value.id||"";
            setJob(value);
            const ids=[];
            let budget=value.remaining;
            for (const e of [...(value.evidence||[])].sort((a,b)=>Number(a.id<=value.prior)-Number(b.id<=value.prior))) {
              if (value.suggested && !value.suggested.includes(e.id)) continue;
              if (e.text.length<=budget && ids.length<12) { ids.push(e.id); budget-=e.text.length; }
            }
            select(ids);
          }
        } catch(e) {
          if (!controller.signal.aborted) {
            if (!local && job?.stage==="review") setLocal({exact:[],count:0,stats:job.stats.at(-1),
              refs:job.refs.filter((_,i)=>keep.includes(i+1))});
            report(e.message); setJob(null);
          }
        } finally {
          if (active.current===controller) { active.current=null; status(""); }
        }
      }
      function citation(r,i) {
        if (!r) return null;
        return r.sessionId ? h("button",{key:i,onClick:()=>open(r),title:r.title},
          sources[r.source]?.name || r.source," · ",day(r.at)," #",r.position) :
          h("details",{key:i},h("summary",null,r.source," · ",r.title," · ",day(r.at)),h(EvidenceText,{text:r.text}));
      }
      function save(item,ref) {
        const refs=ref?[ref]:item.refs.map(id=>job.refs[id-1]).filter(r=>r?.sessionId);
        returnAnswer.current={query,project,job,local,focus,follow};
        create({id:"",fromQA:true,category:"experience",title:(job?.query||query).trim().slice(0,120),detail:item.text.slice(0,600),clipped:item.text.length>600||ref?.clipped,scope:"",
          ref:refs[0],refs:refs.length?refs:undefined});
      }
      const review=job?.stage==="review",done=job?.stage==="done";
      const assistants=done && job.items.length>0 && job.items.every(item=>item.refs.every(id=>job.refs[id-1].role==="assistant"));
      const selected=job?.evidence?.filter(e=>keep.includes(e.id))||[];
      const chars=selected.reduce((n,e)=>n+e.text.length,0);
      const groups=groupMatches(local?.refs||[]);
      const group=groups[focus]||groups[0];
      const first=group?.[0];
      const links=(local?.links||[]).filter(l=>l.sessionId===first?.sessionId);
      const uniqueLinks=[...new Map(links.map(l=>[l.url,l])).values()];
      const cards=local?.refs.filter(r=>!r.sessionId&&!local.exact.some(c=>c.cardId===r.cardId&&c.space===r.space))||[];
      const label=projectLabels(projects);
      const waiting=!job&&!local;
      const recentRows=overview?.rows.filter(r=>!project||r.project===project).slice(0,3)||[];
      const empty=overview&&!overview.overall&&!overview.scan?.active;
      function reset() {clear();edit("");}
      async function copy() {
        try {await navigator.clipboard.writeText(handoff(query,group));notify("已复制问题和本会话摘录，可粘贴给其他 Agent。");}
        catch {notify("复制失败，请手动选择原文。");}
      }
      return h("section",{className:"pm-ask pm-chat"+(waiting?" pm-start":"")},
        waiting ? h(React.Fragment,null,
          h("div",{className:"pm-intro"},h("h2",null,"想从过去的对话里找什么？"),
            h("p",null,empty?"先连接会话来源，再查找过去的讨论。":"搜索本机的 "+(overview?.overall||0)+" 个会话，找到原话后可以继续追问。")),
          empty ? h("button",{className:"dpm-primary",onClick:showSources},"检查会话来源") :
          h("form",{className:"pm-compose",onSubmit:e=>{e.preventDefault();if(query.trim()&&!busy) run("qa-local");}},
            h("input",{type:"search","aria-label":"询问历史",value:query,maxLength:240,
              placeholder:"例如，上次发版前做了哪些检查？",onChange:e=>{clear();edit(e.target.value);}}),
            h("div",{className:"dpm-row pm-between"},
              h("select",{"aria-label":"问答范围",title:project||"全部项目",value:project,onChange:e=>{clear();choose(e.target.value);}},
                h("option",{value:""},"全部项目"),projects.map(p=>h("option",{key:p,value:p},label(p)))),
              h("button",{className:"dpm-primary",disabled:!query.trim()||!!busy},"搜索"))),
          !busy && !empty && recentRows.length>0 && h("div",{className:"pm-recent-list"},
            h("small",null,"最近会话"),
            recentRows.map(r=>h("button",{key:r.id,title:r.title,onClick:()=>browse({id:r.id})},
              h(Source,{id:r.source}),h("span",null,r.title),h("small",null,day(r.at)))))) :
        h("div",{className:"dpm-row pm-between"},
          h("button",{className:"pm-link",onClick:reset},"新搜索"),
          h("button",{className:"pm-bubble",title:"修改问题",onClick:()=>clear()},query,project&&h("small",null," · ",label(project)),"  ✎")),
        (busy||job) && h("div",{className:"dpm-row pm-between"},
          h("small",{role:"status"},busy||job?.query||query),
          h("button",{onClick:()=>clear(false)},done?"返回搜索结果":"取消")),
        error && h("p",{role:"alert"},error),
        job && h("section",{className:"pm-block pm-analysis"},
          !done && h("small",null,job.provider," / ",job.model," · 已调用 ",job.calls," / 3 次 · 可能产生费用"),
          job.stage==="plan" && h("div",null,h("h3",null,"先让模型规划如何查找"),
            h("p",null,job.query),h("small",null,"本轮只发送这个问题。查到的原文须另行核对，最多补查一次。"),
            h("div",{className:"dpm-row"},h("button",{disabled:!!busy,className:"dpm-primary",onClick:()=>run("qa-plan")},"仅发送问题给 "+job.model))),
          review && h("div",null,
            h("h3",null,job.missing?"需要补查 · "+job.missing:"核对发送给模型的证据"),
            job.clarify && !job.missing && h("p",null,"模型建议澄清：",job.clarify," 本地找到了可能相关的记录。可选取材料继续，或修改问题。"),
            job.calls>0 && (!job.clarify||job.missing) && h("small",null,"检索词 · ",job.groups.flat().join(" / ")),
            job.suggested && h("small",null,"按会话标题预选最多 8 条。请核对内容，也可以补选其他记录。"),
            h("p",null,"将发送问题和勾选的材料，可能含私人信息。排除的消息不会在补查中再次选入。"),
            h("div",{className:"dpm-row"},
              h("button",{disabled:!!busy,onClick:()=>select([])},"全不选"),
              h("button",{disabled:!!busy,onClick:()=>select(job.evidence.map(e=>e.id))},"全选"),
              h("small",null,"已选 ",keep.length," 条 · 正文 ",chars," / ",job.remaining," 字符")),
            h("div",{className:"pm-inputs"},job.evidence.map(e=>h("article",{key:e.id},
              h("label",{className:"dpm-row"},h("input",{type:"checkbox",disabled:!!busy,checked:keep.includes(e.id),
                onChange:()=>select(keep.includes(e.id)?keep.filter(id=>id!==e.id):[...keep,e.id])}),
                (job.prior&&e.id>job.prior?"新增 · ":"")+"["+e.id+"] "+(sources[e.source]?.name||e.source)+" · "+
                (e.role==="user"?"你":e.role==="assistant"?"助手":"记录")+" · "+day(e.at)+(e.clipped?" · 节选":"")),
              h("p",null,e.text),citation(job.refs[e.id-1],e.id)))),
            h("details",null,h("summary",null,"查看完整业务数据 · 约 "+Math.ceil(JSON.stringify({query:job.query,evidence:selected}).length*0.8)+" tokens"),
              h("pre",null,JSON.stringify({query:job.query,evidence:selected},null,2))),
            h("button",{className:"dpm-primary",disabled:!!busy||!keep.length||keep.length>12||chars>job.remaining,
              onClick:()=>run("qa-answer")},"确认发送给 "+job.model),
            (keep.length>12||chars>job.remaining) && h("small",null,"请保留至多 12 条并减少正文。")),
          done && h("div",null,h("h3",null,"回答"),assistants && h("small",null,"仅有助手报告，未独立核验"),job.items.map((item,i)=>h("article",{key:i,className:"pm-quote"},
            item.quoted && h("small",null,job.refs[item.refs[0]-1].clipped?"原文节选":"直接引用原文"),
            !assistants && item.refs.every(id=>job.refs[id-1].role==="assistant") && h("small",null,"仅有助手报告，未独立核验"),
            h(EvidenceText,{text:item.text}),
            h("div",{className:"dpm-row"},item.refs.map(id=>citation(job.refs[id-1],id)),
              item.text.length<=600 && item.refs.every(id=>job.refs[id-1].sessionId) && h("button",{onClick:()=>save(item)},"核对后存为记忆")))),
            job.gap && h("p",null,job.gap),
            !!job.rejected?.length && h("small",null,"已略去 ",job.rejected.length," 条未通过核验的结论。",...new Set(job.rejected)),
            job.refs.some(Boolean) && h("details",null,h("summary",null,"查看本次所用依据"),
              job.refs.map((r,i)=>r && h("article",{key:i},citation(r,i),r.sessionId && h("p",null,r.text)))),
            h("small",null,"模型调用 ",job.calls," 次 · 请核对依据，未自动保存")),
          job.stats.map((s,i)=>h("div",{key:i},h(SearchScope,{stats:s})))),
        local && !job && h("div",{className:"pm-found"},
          local.count>0 && h("section",null,h("h3",null,local.count===1?"已确认记忆":"有同名记忆，请核对项目"),
            local.exact.map((c,i)=>h("article",{key:i},h(EvidenceText,{text:c.text}),h("small",null,c.project==="*"?"全局":c.project)))),
          !local.refs.length && !local.count && h("p",{role:"status"},"本地没有匹配记录。试试换一个关键词，或让模型换个说法查找。"),
          groups.length>1 && h("div",{className:"dpm-row pm-between"},
            h("strong",null,"找到 ",groups.length," 个相关会话"),
            h("button",{className:"dpm-primary",disabled:!!busy,onClick:()=>run("qa-start",{fromLocal:true,wide:true})},"跨会话回答 · 先看依据")),
          group && h("section",{className:"pm-thread"},
            h("div",{className:"dpm-row pm-between"},h("small",null,"会话摘录 · ",sources[first.source]?.name," · ",day(first.at)),
              h("button",{className:"pm-link",onClick:copy},"复制交接内容")),
            h("h3",null,first.title),
            uniqueLinks.length>0 && h("div",{className:"pm-link-results"},
              h("small",null,"助手记录中提到的仓库"),
              uniqueLinks.map(l=>h("div",{key:l.url,className:"dpm-row"},
                h("a",{href:l.url,target:"_blank",rel:"noreferrer"},l.url),
                h("button",{className:"pm-link",onClick:()=>open(group.find(r=>r.position===l.position))},"出处 #"+l.position)))),
            notice&&h("small",{role:"status"},notice),
            h("details",{key:first.sessionId,open:!uniqueLinks.length&&!local.count},
            h("summary",null,"查看会话摘录（"+group.length+"）"),
            group.map(r=>h("article",{key:r.position},
              h("div",{className:"dpm-row"},h("strong",null,r.role==="user"?"你":"助手"),
                h("button",{className:"pm-link",onClick:()=>open(r)},"查看原文 #"+r.position),
                h("button",{className:"pm-link",disabled:!!busy,onClick:()=>save(r,r)},"存为记忆")),
              h(EvidenceText,{text:r.text}),r.clipped&&h("small",null,"仅显示节选")))),
            h("form",{className:"pm-compose pm-follow",onSubmit:e=>{
              e.preventDefault();
              if(!busy) run("qa-start",{fromLocal:true,lookup:query.trim(),query:follow.trim()||query.trim(),sessionId:first.sessionId});
            }},
              h("input",{value:follow,maxLength:240,"aria-label":"基于当前会话追问",onChange:e=>ask(e.target.value),
                placeholder:"继续追问，例如最后是怎么解决的？"}),
              h("div",{className:"dpm-row pm-between"},h("small",null,"只用这段会话 · 发送前可核对"),
                h("button",{disabled:!!busy,className:groups.length>1?"":"dpm-primary"},follow.trim()?"预览追问":"仅问这段会话")))),
          groups.length>1 && h("details",{className:"pm-alternatives"},
            h("summary",null,"其他相关会话（"+(groups.length-1)+"）"),
            groups.map(([r],i)=>i!==focus&&h("button",{key:r.sessionId,disabled:!!busy,onClick:e=>{
              e.currentTarget.closest("details").open=false;
              e.currentTarget.closest(".pm-found").scrollIntoView({block:"start"});
              pick(i);ask("");notify("");report("");
            }},h(Source,{id:r.source}),h("span",null,r.title),h("small",null,day(r.at))))),
          cards.length>0 && h("details",null,h("summary",null,"相关记忆（"+cards.length+"）"),
            cards.map((c,i)=>h(EvidenceText,{key:i,text:c.text}))),
          h("div",{className:"dpm-row"},
            local.refs.length>0 && groups.length<=1 && (!group||cards.length>0) &&
              h("button",{disabled:!!busy,onClick:()=>run("qa-start",{fromLocal:true})},"综合多条记录回答"),
            h("button",{className:"pm-link",disabled:!!busy,onClick:()=>run("qa-start")},"让 AI 换个角度查"),
            h("button",{className:"pm-link",disabled:!!busy,onClick:()=>browse({query:query.trim(),project})},"搜原文")),
          h("details",null,h("summary",null,"检索范围"),h(SearchScope,{stats:local.stats}))));
    }

    function LegacyHistory({ open, projects, browse }) {
      const [text, edit] = useState(""), [project, choose] = useState(""), [params, submit] = useState(null);
      const [previewId, allow] = useState("");
      const request = useRequest("question", params);
      const result = request.value;
      const answer = useRequest("answer", result && previewId && { ...params, previewId });
      function clear() { submit(null); allow(""); }
      return h("section", {className:"pm-ask"},
        h("form",{className:"dpm-search dpm-row", onSubmit:e => { e.preventDefault(); if (text.trim()) {
          allow(""); submit({query:text.trim(), project, revision:Date.now()});
        }}},
          h("input",{type:"search",maxLength:240,value:text,placeholder:"问问历史，例如「上次 DSH 插件怎么更新的？」",
            "aria-label":"询问历史", onChange:e => { clear(); edit(e.target.value); }}),
          h("select",{value:project,"aria-label":"问答范围",onChange:e => {clear(); choose(e.target.value);}},
            h("option",{value:""},"全部项目"),projects.map(p => h("option",{key:p,value:p},p))),
          h("button",{className:"dpm-primary",disabled:!text.trim() || request.loading},"本地问答"),
          h("button",{type:"button",onClick:() => browse({query:text.trim(),project})},"搜原文")),
        request.loading && h("small",{role:"status"},"正在查找会话证据…"),
        request.error && h("p",{role:"alert"},request.error),
        result && h("section",{className:"pm-block"},
          h("div",{className:"dpm-row pm-between"},h("h3",null,"历史问答"),h("button",{onClick:clear},"收起结果")),
          h("small",null,"检索 ",result.total," 个会话 · 命中 ",result.count," 个 · 读取失败 ",result.failed," 个"),
          !result.refs.length ? h("p",null,"没有足够的证据。请尝试具体工具名或工作对象。") :
          h(React.Fragment,null,
            result.answers ? h("div",null,
              result.conflicts && h("strong",null,"找到多个不同的值，请核对项目和时间。"),
              result.answers[0].state==="past" && h("strong",null,"只有历史记录，当前值待核实。"),
              result.answers.map((a,i)=>h("section",{key:i},
                h("small",null,a.state==="past"?"历史 · ":"",a.entity," · ",a.property),
                h("p",null,/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/.test(a.value)
                  ? h("a",{href:a.value,target:"_blank",rel:"noreferrer"},a.value) : h("strong",null,a.value)),
                h("small",null,a.model?"模型提炼 · 待核实":"发布记录 · 助手报告"),
                a.refs.map(id=>{
                  const r=result.refs[id-1];
                  return h("button",{key:id,onClick:()=>open(r)},sources[r.source]?.name || r.source," · ",day(r.at)," #",r.position);
                }))),
              !!result.omitted && h("small",null,"另有 "+result.omitted+" 个值，请缩小范围。"))
              : h(React.Fragment,null,h("small",null,"本地摘录 · 请核对上下文，助手回复可能未经验证"),
                h(Cite,{e:result.refs[result.lead],open})),
            h("details",null,h("summary",null,"核对全部摘录 · "+result.refs.length),
              result.refs.map((e,i) => h("div",{key:i},h("small",null,"依据 ",i+1),h(Cite,{e,open})))),
            result.model && h("details",null,h("summary",null,"预览发送给 "+result.model+" 的问题与摘录"),
              h("pre",null,JSON.stringify(result.payload,null,2)),
              h("button",{disabled:!!previewId,onClick:() => allow(result.previewId)},"确认发送并归纳")),
            answer.loading && h("p",null,"正在归纳…"),
            answer.error && h("p",{role:"alert"},answer.error),
            answer.value && h("div",null,h("h3",null,"AI 归纳 · 请核实依据"),
              !answer.value.length && "没有充分证据。",
              answer.value.map((a,i) => h("p",{key:i},a.text," ",a.refs.map(id => h("button",{key:id,onClick:() => open(result.refs[id-1])},"依据 "+id))))))));
    }

    const modeNames = {topic:"专题归纳",cases:"问题复盘",workflow:"提炼流程",review:"周期总结",
      profile:"偏好分析",experience:"经验提炼",conflicts:"规则冲突分析",recommend:"推荐理由"};
    const withTurn = e => [e,...(e.context ?? []),e.reply];
    function Synthesis({mode,rows=[],cards=[],open,create,output,caption}) {
      const refs = [];
      const seen = new Set();
      for (const e of rows) {
        if (!e?.sessionId || !Number.isInteger(e.position)) continue;
        const key = JSON.stringify([e.sessionId,e.position]);
        if (!seen.has(key)) refs.push({sessionId:e.sessionId,position:e.position});
        seen.add(key);
      }
      if (!refs.length && !cards.length) return null;
      if (cards.some(c=>!c.scope)) return h("small",null,"仅自己可见的记忆不能参与 AI 分析，请取消勾选。");
      if (cards.length>12) return h("small",null,"一次最多对照 12 条记忆。");
      const input = {mode,refs:refs.slice(0,36),cards:cards.map(c=>c.id)};
      return h(AnalysisPanel,{key:JSON.stringify(input),input,open,create,output,caption,total:refs.length});
    }

    function workflowSteps(items) {
      return (items || []).filter(item => item.kind === "步骤");
    }

    function AnalysisPanel({input,open,create,output,caption,total}) {
      const [state,set] = useState(null);
      const [skip,omit] = useState([]);
      const request = useRef(null);
      useEffect(()=>()=>request.current?.abort(),[]);
      const mode=input.mode;
      const name=caption||modeNames[mode];
      function close() { request.current?.abort(); request.current=null; set(null); omit([]); }
      async function run(args,preview) {
        if (request.current) return;
        const controller=request.current=new AbortController();
        set({busy:true,preview,args});
        try {
          const result=await call(preview?"synthesis-generate":"synthesis-preview",
            {...args,previewId:preview?.key},controller.signal);
          if (controller.signal.aborted) return;
          const batch=preview || result;
          set({args,preview:batch,items:preview?result.items:batch.cached,at:result.at,cached:!preview && !!batch.cached});
          omit([]);
        } catch (e) {
          if (!controller.signal.aborted) set({error:e.message});
        } finally { if (request.current===controller) request.current=null; }
      }
      if (!state) return h("button",{className:"pm-link",onClick:()=>run(input)},"预览 AI "+name);
      const {args,preview,items,busy,error}=state;
      const evidence=preview?.payload.evidence || [];
      const label = e => e.role==="memory" ? (e.scope==="global"?"全局记忆":"项目记忆") :
        sources[e.source].name+" · 会话 "+e.session+" · "+(e.role==="user"?"你":"助手");
      const kept=preview?.origins.filter((_,i)=>!skip.includes(i)) || [];
      function exportResult(skill) {
        const rows=skill?workflowSteps(items):items;
        if (!rows.length) return;
        const lines=rows.map((item,i)=>(skill ? (i+1)+". " : "## "+item.kind+" · ")+item.title+"\n\n"+item.detail+
          "\n\n依据 "+item.refs.map(id=>"["+id+"]").join(" "));
        const ids=[...new Set(rows.flatMap(item=>item.refs))];
        const refs=ids.map(id=>"["+id+"] "+label(evidence[id-1])+" · "+day(evidence[id-1].at)+
          (preview.origins[id-1].sessionId?" · "+preview.origins[id-1].sessionId+" #"+preview.origins[id-1].position:""));
        const head=skill?'---\nname: personal-workflow\ndescription: '+JSON.stringify(rows[0].title+"。根据已选会话整理，使用前检查适用条件。")+
          '\n---\n\n# '+rows[0].title+"\n\n## 步骤与验收":"# "+name;
        output({name:skill?"SKILL.md":"analysis.md",text:[head,...lines,"## 参考记录",...refs].join("\n\n")});
      }
      return h("section",{className:"pm-analysis","aria-label":"AI "+name},
        h("div",{className:"dpm-row pm-between"},h("b",null,"AI "+name),
          h("button",{onClick:close},busy?"取消":"收起")),
        error && h("p",{role:"alert"},error),
        error && h("button",{onClick:()=>run(input)},"重新预览"),
        busy && h("p",{role:"status"},preview?"正在归纳，结果不会自动写入记忆…":"正在本机准备材料…"),
        preview && h(React.Fragment,null,
          h("small",null,preview.provider," / ",preview.model," · ",evidence.length," 条材料",
            total>36?" · 最多取前 36 条消息，共 "+total+" 条可选来源":"",
            items ? (state.cached?" · 已复用本机缓存":" · 已缓存在本机")+" · "+day(state.at) : " · 仅点击确认后发送，可能产生费用"),
          !items && h("p",null,"请检查下方摘录，可能包含私人内容。取消勾选可排除材料。模型仅收到编号、角色、来源、时间和文字，工作区与会话用编号代替。"),
          h("details",{open:!items},h("summary",null,items?"查看本次依据":"核对发送内容"),
            h("div",{className:"pm-inputs"},evidence.map((e,i)=>h("article",{key:i},
              h("label",{className:"dpm-row"},!items && h("input",{type:"checkbox",disabled:busy,
                checked:!skip.includes(i),onChange:()=>omit(skip.includes(i)?skip.filter(n=>n!==i):[...skip,i])}),
                "["+e.id+"] "+label(e),e.workspace?" · 工作区 "+e.workspace:"",e.at?" · "+e.at:""),
              h("p",null,e.text))))),
          !busy && !items && (skip.length ? h("button",{disabled:!kept.length,onClick:()=>run({mode,
            refs:kept.filter(e=>e.sessionId).map(({sessionId,position})=>({sessionId,position})),cards:kept.filter(e=>e.cardId).map(e=>e.cardId)})},
            "重新预览保留的 "+kept.length+" 条") :
            h("button",{className:"dpm-primary",onClick:()=>run(args,preview)},"确认发送给 "+preview.model)),
          items && !items.length && h("p",null,"没有找到证据充分的结论。"),
          items?.map((item,i)=>{
            const refs=item.refs.map(id=>preview.origins[id-1]);
            return h("article",{key:i,className:"pm-quote"},
              h("strong",null,item.kind," · ",item.title),h("p",null,item.detail),
              h("div",{className:"dpm-row"},item.refs.map(id=>{
                const ref=preview.origins[id-1];
                return ref.sessionId ? h("button",{key:id,onClick:()=>open(ref)},"依据 "+id+" · 原文 #"+ref.position) :
                  h("details",{key:id},h("summary",null,"依据 "+id+" · 记忆"),h("p",null,evidence[id-1].text));
              }),
              create && refs.every(r=>r.sessionId) && h("button",{onClick:()=>create({id:"",scope:"",title:item.title,detail:item.detail,
                category:item.kind==="偏好"?"rule":item.kind==="步骤"?"reusable":"experience",ref:refs[0],refs})},"核对后存为记忆")));
          }),
          items?.length>0 && h("div",{className:"dpm-row"},h("small",null,"AI 归纳可能有误，请核对出处。"),
            output && h("button",{onClick:()=>exportResult(false)},"编辑 Markdown"),
            output && mode==="workflow" && (workflowSteps(items).length ?
              h("button",{onClick:()=>exportResult(true)},"编辑 Skill 草稿（仅步骤）") :
              h("small",null,"本批没有可复用步骤。请补充操作过程后再生成 Skill。")))));
    }

    function GroupDetail({ group, open, create, output, workflow, mode }) {
      const [ids, select] = useState([]);
      const rows = group.rows;
      const selected = rows.filter((_,i) => ids.includes(i));
      return h("details",{className:"pm-topic"},
        h("summary",null,h("b",null,group.name),"　",group.status || group.count + " 个会话","　",
          h("small",{title:group.project},group.project && projectName(group.project)+" · ",group.sources.map(s => sources[s].name).join(" / "))),
        h("p",null,workflow ? "选择可复用的要求。生成后请调整步骤，草稿不会自动执行。" :
          "按时间倒序列出用户原话。展开回复核对尝试和结果，关联不代表因果。"),
        h("small",null,"最近 ",rows.length," 条 · ",group.projects.length," 个项目"),
        !workflow && h(Synthesis,{mode,open,create,output,rows:rows.flatMap(withTurn)}),
        !workflow && h(React.Fragment,null,
          h("div",{className:"pm-topic-overview"},
            [["决定与做法",["决定","做法","偏好","纠正"]],["最近反馈",["用户确认","失败反馈","已搁置"]],
              ["问题与想法",["问题","想法","跟进意向"]]].map(([label,kinds])=>{
              const item=rows.find(e=>kinds.includes(e.kind));
              return item && h("div",{key:label},h("b",null,label),h("p",null,item.text),
                h("button",{className:"pm-link",onClick:()=>open(item)},day(item.at)," · 原文 #",item.position));
            })),
          h("button",{onClick:() => output({name:"topic.md",text:["# "+group.name,
            "涉及 "+group.count+" 个会话 · "+group.sources.map(s=>sources[s].name).join(" / "),
            ...[["决定与做法",["决定","做法","偏好","纠正"]],["尝试与结果",["用户确认","失败反馈","已搁置"]],
              ["问题与需求",["问题","想法","跟进意向","请求"]]].flatMap(([label,kinds])=>["## "+label,
              ...rows.filter(r=>kinds.includes(r.kind)).map(r=>outputLine(r)+(r.reply ? "\n  "+outputLine(r.reply) : ""))])].join("\n\n")})},"整理为专题笔记")),
        rows.map((e,i) => h("div",{key:i},workflow && h("label",{className:"dpm-row"},
          h("input",{type:"checkbox",checked:ids.includes(i),onChange:() => select(ids.includes(i) ? ids.filter(n => n!==i) : [...ids,i])}),"纳入草稿"),
          h(Cite,{e,open,create}))),
        workflow && selected.length>0 && h(Synthesis,{mode:"workflow",rows:selected.flatMap(withTurn),open,create,output}),
        workflow && h("div",{className:"dpm-row"},["SOP","检查清单","提示词","技术方案","Skill"].map(type =>
          h("button",{key:type,disabled:!selected.length,onClick:() => output({text:template(type,group,selected),
            name:type === "Skill" ? "SKILL.md" : type+".md"})},"生成"+type))));
    }

    function collaborationNote(cards) {
      return ["# 如何与我协作", ...cards.map(c => "## "+c.title+"（"+scopeLabel(c.scope)+"）\n\n"+c.detail)].join("\n\n");
    }
    function About({ version, data, open, create, output, navigate }) {
      const memory = useRequest("memory-get",{version});
      const [chosen, set] = useState([]);
      const [show, reveal] = useState(false);
      const cards = (memory.value?.cards ?? []).filter(c => !memory.value.draft?.proposals.some(p => p.replace === c.id));
      const selected = cards.filter(c => chosen.includes(c.id));
      return h("section",{className:"pm-block"},
        h("h2",null,"关于我"), h("p",null,"从你确认的记忆中选择要交给下一个 Agent 的内容。仅自己可见的记录默认隐藏。"),
        h("div",{className:"dpm-row"},
          h("button",{onClick:() => navigate("memory")},"管理规则与适用范围"),
          h("button",{"aria-pressed":show,onClick:() => {reveal(!show); set([]);}},show ? "隐藏私有记录" : "显示私有记录"),
          h("button",{className:"dpm-primary",disabled:!selected.length,onClick:() => output({name:"collaboration.md",
            text:collaborationNote(selected)})},"生成协作说明（"+selected.length+"）")),
        memory.error && h("p",{role:"alert"},memory.error),
        cards.filter(c => show || c.scope).map(c => h("details",{key:c.id,className:"pm-topic"},
          h("summary",null,memoryTypes[c.category].label," · ",c.title," · ",scopeLabel(c.scope)),
          h("p",null,c.detail),h(Evidence,{refs:c.evidence,open}),
          h("label",{className:"dpm-row"},h("input",{type:"checkbox",checked:chosen.includes(c.id),
            onChange:() => set(chosen.includes(c.id) ? chosen.filter(id => id!==c.id) : [...chosen,c.id])}),"纳入说明"))),
        h("h3",null,"关注方向与工具"),
        h("p",null,"按提到的会话数排列，不能据此推断熟练程度。"),
        h("div",{className:"dpm-row"},data.topics.filter(t=>t.rows.length).sort((a,b)=>b.count-a.count).slice(0,12).map(t =>
          h("button",{key:t.name,onClick:() => open(t.rows[0])},t.name," · ",t.count))),
        data.tools.length>0 && h("small",null,"技术提及 · ",data.tools.join("、")),
        h("h3",null,"工作习惯与纠正 · 待核实"),
        h(Synthesis,{mode:"profile",rows:data.candidates.filter(e=>["偏好","纠正","做法"].includes(e.kind)),open,create,output}),
        !data.candidates.some(e => ["偏好","纠正","做法"].includes(e.kind)) && h("small",null,"暂无新的偏好或做法。"),
        data.candidates.filter(e => ["偏好","纠正","做法"].includes(e.kind)).map(e => h(Cite,{key:e.key,e,open,create})));
    }
    function Desk({view,version,open,create,navigate,output,project}) {
      const [span, period] = useState(7), [offset, page] = useState(0);
      const [keyword, filter] = useState(""), [term, type] = useState("");
      const [revision, reload] = useState(0), [error, report] = useState("");
      const [kind, choose] = useState("");
      const request = useRequest("desk", {version,span,offset,keyword:view==="topics"?keyword:"",revision});
      const data = request.value;
      async function update(op, input) {
        try { await call(op,input); report(""); reload(n=>n+1); }
        catch (e) { report(e.message); }
      }
      if (!data) return h("p",{role:"status"},request.error || "正在整理个人知识…");
      const r = data.report;
      const filtered = data.candidates.filter(e => !kind || kind===e.kind);
      const list = (groups, workflow=false) => groups.length ? groups.map(g =>
        h(GroupDetail,{key:JSON.stringify([view,g.name,g.project,g.latest]),group:g,open,create,output,workflow,mode:view==="cases"?"cases":"topic"})) :
        h("small",null,"暂未找到足够的记录。");
      return h("div",{className:"pm-home pm-workspace"},
        error && h("p",{role:"alert"},error),
        h(Coverage,{stats:data.stats}),
        view==="about" && h(About,{version,data,open,create,output,navigate}),
        view==="topics" && h("section",{className:"pm-block"},
          h("h2",null,"研究专题"),h("small",null,"按工具、技术名和主题词关联不同工作区。可将同一专题的不同叫法用逗号隔开。"),
          !keyword && data.seeds?.length>1 && h(Synthesis,{mode:"topic",caption:"跨会话主题发现",rows:data.seeds,open,create,output}),
          h("form",{className:"dpm-search dpm-row",onSubmit:e=>{e.preventDefault();filter(term.trim());}},
            h("input",{placeholder:"例如 Obsidian，黑曜石，双链笔记",value:term,maxLength:120,onChange:e=>type(e.target.value)}),
            h("button",{className:"dpm-primary"},"归组"),
            keyword && h("button",{type:"button",onClick:()=>{type("");filter("");}},"全部专题")),
          h("div",{className:"dpm-row"},data.savedTopics.map(t=>h("button",{key:t,onClick:()=>{type(t);filter(t);}},t)),
            keyword && h("button",{onClick:()=>update("topic",{key:keyword,remove:data.savedTopics.includes(keyword)})},
              data.savedTopics.includes(keyword)?"取消收藏专题":"收藏专题")),
          list(keyword ? data.topics.slice(0,1).filter(t=>t.count) : data.topics)),
        view==="cases" && h("section",{className:"pm-block"},
          h("h2",null,"问题与后续"),h("small",null,"按同一项目、具体对象和动作对照。状态来自最近的用户原话，需核对，不自动变更待办。"),
          list(data.histories)),
        view==="routines" && h("section",{className:"pm-block"},
          h("h2",null,"可以复用的工作"), h("small",null,"同一操作在不同会话出现至少两次。展开后选择具体要求，生成可编辑模板。"),
          list(data.routines,true)),
        view==="review" && h("section",{className:"pm-block"},
          h("div",{className:"dpm-row pm-between"},h("h2",null,"回顾 · "+r.start+" 至 "+r.end),
            h("button",{className:"dpm-primary",disabled:!!data.stats.pending || data.stats.scanning,
              onClick:()=>output({name:"review-"+r.end+".md",text:reportNote(r)})},"整理为 Markdown")),
          h("div",{className:"dpm-row"},[1,7,30,90,180,365].map((n,i)=>h("button",{key:n,"aria-pressed":span===n,
            onClick:()=>{period(n);page(0);}},["今天","7 天","30 天","90 天","半年","一年"][i])),
            h("button",{disabled:offset>=365,onClick:()=>page(offset+1)},"上一期"),
            h("button",{disabled:!offset,onClick:()=>page(offset-1)},"下一期")),
          h("small",null,r.sessions," 个会话有摘录 · UTC 滚动周期 · 按消息时间，缺失时取会话时间"),
          h(Synthesis,{mode:"review",rows:reportGroups.flatMap(([key])=>r[key]).filter(e=>e.sessionId).sort((a,b)=>b.at.localeCompare(a.at)),open,create,output}),
          reportGroups.map(([key,label])=>h("details",{key,className:"pm-topic",open:key==="achievements" || key==="outcomes"},
            h("summary",null,label," · ",r[key].length),
            !r[key].length && h("small",null,"本期未发现相关记录。"),
            r[key].map((e,i)=>h(Cite,{key:i,e,open,create})))),
          h("h3",null,"关注方向 · 本期与上期会话数"),
          h("div",{className:"dpm-row"},r.trends.map(t=>h("span",{key:t.name},t.name,"　",t.count," / ",t.before)))),
        view==="queue" && h("section",{className:"pm-block"},
          h("div",{className:"dpm-row pm-between"},h("h2",null,"待整理 · "+filtered.length),
            data.dismissed>0 && h("button",{onClick:()=>update("dismiss",{reset:true})},"恢复已忽略的 "+data.dismissed+" 条")),
          h("small",null,"优先展示用户反馈、纠正和反复提到的内容。请先查看原文，确认是否值得长期保留。"),
          h("div",{className:"dpm-row"},["",...new Set(data.candidates.map(e=>e.kind))].map(k=>h("button",{key:k,
            "aria-pressed":kind===k,onClick:()=>choose(k)},k || "全部"))),
          h(Synthesis,{mode:"experience",rows:filtered.flatMap(withTurn),open,create,output}),
          filtered.map(e=>h(Cite,{key:e.key,e,open,create,ignore:key=>update("dismiss",{key})}))));
    }
    function Coverage({stats:s}) {
      return h("small",{role:"status"},"发现 ",s.total," 个会话 · 概览已索引 ",s.used," · 有效 AI 摘要 ",s.summaries," · 概览限最近 500 个会话，每个最多 48 条摘录",
        s.omitted ? " · 未列出 "+s.omitted+" 条更早摘录" : "", s.scanning ? " · 扫描中" : "",
        s.pending ? " · 索引中 "+s.pending : "",s.failures ? " · 读取失败 "+s.failures : "");
    }
    function Highlights({desk,navigate,open}) {
      if (!desk.value) return h("small",{role:"status"},desk.error || "正在核对近期工作…");
      const {topics,routines,report,stats,related} = desk.value;
      return h("section",{className:"pm-block pm-highlights"},
        h("div",{className:"dpm-row pm-between"},h("h3",null,"近 7 天值得回顾的事"),
          h("button",{className:"pm-link",onClick:()=>navigate("review")},"查看回顾 →")),
        report.highlights.map((e,i)=>h(Cite,{key:i,e:{...e,brief:e.text?.replace(/\[([^\]]+)\]\([^)]+\)/g,"$1").split(/(?<=[。！？])\s*/).slice(0,2).join("").slice(0,106)},open})),
        !report.highlights.length && h("small",null,"暂未发现已确认的成果或经验，去项目空间核对进展。"),
        related.length>0 && h("h3",null,"与最近工作相关的记忆"),
        related.length>0 && desk.value.modelRefs?.length>0 && h(Synthesis,{mode:"recommend",rows:desk.value.modelRefs,cards:related.map(r=>r.card),open}),
        related.map(({card})=>h("details",{key:card.id},h("summary",null,card.title),h("p",null,card.detail),h(Evidence,{refs:card.evidence,open}))),
        h("div",{className:"dpm-row"},h("button",{onClick:()=>navigate("queue")},"整理新知识"),
          h("button",{onClick:()=>navigate("routines")},routines.length?"发现重复工作 · "+routines[0].name:"复用工作流程"),
          h("button",{onClick:()=>navigate("topics")},"研究专题 →")),
        topics.length>0 && h("small",null,topics.map(t=>t.name).join(" · ")),
        h(Coverage,{stats}));
    }

    function Overview({ desk, onHandled, overview, browse, navigate, project, insights, showSources }) {
      const info = overview.dashboard;
      const week = info.weekly;
      const empty = !overview.overall && !overview.scan?.active;
      const label = projectLabels(overview.projects);
      return h("div", { className: "pm-home pm-dashboard" },
        empty ? h("section", { className: "pm-block pm-welcome" },
          h("h2", null, "从第一条会话开始"),
          h("p", null, "还没有发现可读的会话。可以查看本机日志目录的识别结果，或导入其他来源。"),
          h("div", { className: "dpm-row" }, h("button", { className: "dpm-primary", onClick: showSources }, "检查会话来源"),
            h("button", { onClick: () => navigate("memory") }, "打开记忆库")) ) :
          h("div", { className: "pm-week dpm-row" },
            h("strong", null, "近 7 天"),
            h("span", null, week.count, " 个会话 · ", week.projects, " 个项目 · ", week.sources, " 个来源"),
            week.top && h("button", { className: "pm-top-project", title: week.top[0],
              onClick: () => browse({ project: week.top[0], since: recent(6) }) },
              "最活跃 · ", label(week.top[0]), "（", week.top[1], "）"),
            h("button", { className: "pm-link", onClick: () => navigate("review") }, "周期总结 →")),
        h("div", { className: "pm-board" },
          h("div", { className: "pm-stack-col" },
            info.pending !== null && h("button", { className: "pm-notice", onClick: () => navigate("extract") },
              info.pending ? info.pending + " 条记忆草稿待审核 →" : "查看上次提炼结果 →"),
            !empty && h(Highlights,{desk,navigate,open:insights.open}),
            h(Attention, { project, create: insights.create, onHandled }),
            !empty && h(Takeaways, insights),
            !empty && h(Discoveries, { ...insights, brief: true }),
            !empty && h("details",null,h("summary",null,"会话活动与来源"),h(Activity, { info, browse }))),
          h("div", { className: "pm-stack-col" },
            !empty && h("section", { className: "pm-block pm-resume" },
              h("div", { className: "dpm-row pm-between" }, h("h3", null, "继续上次"),
                h("button", { className: "pm-link", onClick: () => browse() }, "全部会话 →")),
              !overview.rows.length && h("small", null, "正在查找本机会话…"),
              overview.rows.slice(0, 4).map(row => {
                const resume = desk.value?.recent.find(s=>s.id===row.id);
                const latest = resume?.latest;
                return h("article", { key: row.id },
                h("button", { className: "pm-resume-row",
                title: row.title, onClick: () => browse({ id: row.id }) },
                h("b", null, desk.value?.titles[row.id] || row.title), h("small", null, day(row.at)),
                h("span", { className: "dpm-row" }, h(Source, { id: row.source }),
                  row.project && h("small", { title: row.project }, label(row.project)))),
                resume?.ai ? h("p",{className:"pm-last"},"AI 摘要 · "+resume.ai.slice(0,110)) : latest && h("p",{className:"pm-last"},latest.kind+" · "+latest.text.slice(0,88)),
                info.memories > 0 && h(Reuse, { row, open: insights.open })); })),
            info.projects.length > 0 && h("section", { className: "pm-block pm-recent" },
              h("div", { className: "dpm-row pm-between" }, h("h3", null, "最近项目"),
                h("button", { className: "pm-link", onClick: () => navigate("recap") }, "项目空间 →")),
              info.projects.slice(0, 4).map(p => h("div", { key: p.path, className: "pm-project" },
                h("button", { title: p.path, onClick: () => project(p.path) }, label(p.path)),
                h("button", { className: "pm-link", onClick: () => browse({ project: p.path }) }, p.total, " 个会话"),
                h("div", { className: "dpm-row" }, Object.entries(p.counts).map(([id, n]) =>
                  h("button", { key: id, onClick: () => browse({ project: p.path, source: id }) }, h(Source, { id }), " ", n)))))),
            h("div", { className: "dpm-row pm-between pm-shortcuts" },
              h("button", { className: "pm-link", onClick: () => navigate("memory") }, info.memories, " 条已确认记忆 →"),
              h("button", { onClick: () => navigate("extract") }, "记忆提炼")))));
    }

    function Panel({ openDsh }) {
      const [revision, setRevision] = useState(0);
      return h(Workspace, { key: revision, openDsh, restored: () => setRevision(n => n + 1) });
    }

    function Workspace({ openDsh, restored }) {
      const [view, setView] = useState("home");
      const [note, output] = useState(null);
      const sections = [[["home","首页"]],[["library","全部会话"]],[["distill","记忆提炼"]],[["preferences","个人偏好"]],[["instructions","我的指令"]]];
      const activeGroup = sections.find(group => group.some(([id]) => id===view));
      const panel = useRef(null);
      React.useLayoutEffect(() => { panel.current.scrollTop = 0; }, [view]);
      const [dateFilter, setDateFilter] = useState("");
      const [seed, setSeed] = useState(null);
      const [memoryTarget, setMemoryTarget] = useState(null);
      const [recapProject, setRecapProject] = useState("");
      const [assignProject, setAssignProject] = useState(null);
      const [source, setSource] = useState("");
      const [project, setProject] = useState("");
      const [since, setSince] = useState("");
      const [saved, setSaved] = useState(false);
      const [query, setQuery] = useState("");
      const [submitted, setSubmitted] = useState("");
      const [offset, setOffset] = useState(0);
      const [selection, setSelection] = useState(null);
      const [version, setVersion] = useState(0);
      const [completions, setCompletions] = useState(() => new Map());
      const [review, setReview] = useState(0);
      function onHandled(path) {
        if (path) setCompletions(prev => new Map(prev).set(path, (prev.get(path) ?? 0) + 1));
        else setReview(n => n + 1);
      }
      const [importSource, setImportSource] = useState("");
      const [drafts, setDrafts] = useState(() => new Map());
      const [annotations, setAnnotations] = useState(() => new Map());
      const [filterRevision, updateFilters] = useState(0);
      const [noted, setNoted] = useState(false);
      const returnPosition = useRef(null);
      function draftFor(id, value) {
        setDrafts(previous => {
          const next = new Map(previous);
          if (value === null) next.delete(id);
          else next.set(id, value);
          return next;
        });
      }
      const [status, setStatus] = useState("");
      const [error, setError] = useState("");
      const [busy, setBusy] = useState(false);
      const reader = useRef(null);
      const hit = useRef(null);
      const list = useRef(null);
      const [scanRevision, updateScan] = useState(0);
      const filters = { day: dateFilter, source, project, since, saved, noted, offset, version };
      const baseView = !dateFilter && !source && !project && !since && !saved && !noted && !offset;
      const listing = useRequest("list", view === "library" && !submitted && !baseView && { ...filters, fast: true }, scanRevision + (saved || noted ? filterRevision : 0));
      const library = useRequest("list", { version, dashboard: true, fast: true }, scanRevision);
      const searching = useRequest("search", view === "library" && submitted && { ...filters, query: submitted }, saved || noted ? filterRevision : 0);
      const active = submitted ? searching : baseView ? library : listing;
      const overview = library.value;
      const [summaryRevision, updateSummaries] = useState(0);
      const [dayKey,setDayKey]=useState(()=>recent(0));
      useEffect(()=>{
        const timer=setInterval(()=>setDayKey(recent(0)),60000);
        return ()=>clearInterval(timer);
      },[]);
      const desk = useRequest("desk", ["overview","library"].includes(view) && {home:true,version,review,dayKey,summaryRevision},scanRevision);
      // Keep the current review target stable as more projects arrive.
      useEffect(() => {
        if (view === "recap" && !recapProject && overview?.defaultProject)
          setRecapProject(overview.defaultProject);
      }, [view, recapProject, overview?.defaultProject]);
      const rows = active.value?.groups ?? active.value?.rows ?? [];
      const selected = selection;
      const reading = useRequest("open", view === "library" && selected && { ...selected, version });
      const detail = reading.value;
      // A newly opened transcript is authoritative, including edits made in another window.
      useEffect(() => {
        if (!detail) return;
        setAnnotations(previous => previous.has(detail.id)
          ? new Map(previous).set(detail.id, detail.saved) : previous);
      }, [detail]);
      const annotation = annotations.has(detail?.id) ? annotations.get(detail.id) : detail?.saved;
      const favorite = !!annotation && annotation.favorite !== false;
      const draft = drafts.get(detail?.id);
      function saveAnnotation(change) {
        const id = detail.id;
        action(async () => {
          const entry = await call("save", { id, ...change });
          setAnnotations(previous => new Map(previous).set(id, entry));
          if (change.noteOnly) draftFor(id, null);
          const removed = !entry || (saved && entry.favorite === false) || (noted && !entry.note);
          if ((saved || noted) && count === 1 + offset && offset && removed) setOffset(offset - 30);
          updateFilters(n => n + 1);
        });
      }
      const refresh = () => { setAnnotations(new Map()); setVersion(n => n + 1); };

      const [auto, configure] = useState(null);
      const [autoMessage, autoReport] = useState("");
      const settings = useRequest("auto-status", { view });
      useEffect(() => { if (settings.value) configure(settings.value); }, [settings.value]);
      useEffect(() => {
        if (!auto?.sources.length || auto.paused || !["ask","discover"].includes(view)) return;
        const controller = new AbortController();
        async function step() {
          if (document.hidden) return;
          try {
            const result = await call("auto-step", {}, controller.signal);
            if (controller.signal.aborted) return;
            if (result.processed) updateSummaries(n => n + 1);
            autoReport(result.skipped ? result.skipped + " 个会话无法读取" : "");
          } catch (error) {
            if (!controller.signal.aborted) autoReport(error.message);
          }
        }
        const timer = setInterval(step, 61000);
        step();
        return () => { clearInterval(timer); controller.abort(); };
      }, [auto, view]);
      // Only refresh an idle inbox. Keep the open reader, edits and review selection stable.
      useEffect(() => {
        if (view !== "library" || !overview || selected || importSource || busy || submitted) return;
        const controller = new AbortController();
        let pending = false;
        async function check() {
          if (document.hidden || pending) return;
          pending = true;
          try {
            const revision = await call("rescan", {}, controller.signal);
            if (!controller.signal.aborted && revision !== overview.localRevision) updateScan(n => n + 1);
          } catch { /* The next scan or manual refresh retries transient host errors. */ }
          finally { pending = false; }
        }
        const timer = setInterval(check, 30000);
        window.addEventListener("focus", check);
        return () => {
          clearInterval(timer);
          window.removeEventListener("focus", check);
          controller.abort();
        };
      }, [view, overview, selected, importSource, busy, submitted]);
      async function rescan() {
        await call("rescan", { refresh: true, fast: true });
        refresh();
      }

      useEffect(() => {
        if (detail && reader.current) {
          reader.current.scrollTop = 0;
          hit.current?.scrollIntoView({ block: "nearest" });
        }
      }, [detail]);
      useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [source, project, since, saved, noted, dateFilter, submitted, offset]);

      useEffect(() => { setAssignProject(null); }, [detail?.id]);
      function resetSelection() { returnPosition.current = null; setOffset(0); setSelection(null); }
      React.useLayoutEffect(() => {
        if (!selected && returnPosition.current && view === "library") {
          const { top, inner, element } = returnPosition.current;
          returnPosition.current = null;
          panel.current.scrollTop = top;
          if (list.current) list.current.scrollTop = inner;
          if (element?.isConnected) element.focus({ preventScroll: true });
        }
      }, [selected, view]);
      const task=useDistillTask();
      const [extractTarget,extractToSearch]=useState(null);
      const [citation, openEvidence] = useState(null);
      function browse(input = {}) {
        resetSelection(); setSource(input.source || ""); setProject(input.project || ""); setSaved(false); setNoted(false);
        setSince(input.since || ""); setDateFilter(input.day || ""); setQuery(input.query || ""); setSubmitted(input.query || "");
        if (input.id) setSelection({ id: input.id });
        setView("library");
      }
      function filter(set, value) { set(value); resetSelection(); }
      function select(row, position) {
        if (panel.current.clientWidth <= 800) {
          returnPosition.current = { top: panel.current.scrollTop, inner: list.current.scrollTop, element: document.activeElement };
          panel.current.scrollTop = 0;
        }
        setSelection({ id: row.id, position });
      }
      async function action(run) {
        setBusy(true); setError(""); setStatus("");
        try { await run(); }
        catch (problem) { setError(problem.message); }
        finally { setBusy(false); }
      }
      const discoveries = useDiscovery("", version, ["overview", "discover"].includes(view), summaryRevision);
      const returnAnswer=useRef(null);
      useEffect(()=>{ if (view!=="memory" && view!=="ask") returnAnswer.current=null; },[view]);
      const insights = { returnAnswer, data: discoveries, navigate: setView, open: openEvidence, browse,
        create: item => { setSeed(item); setView("memory"); } };
      const projectLabel = React.useMemo(() => projectLabels(overview?.projects ?? []), [overview]);
      const currentSource = sources[source]?.name;
      const count = active.value?.total;
      const [savedIds, notedIds] = React.useMemo(() => {
        const stars = new Set(overview?.saved);
        const notes = new Set(overview?.noted);
        for (const [id, entry] of annotations) {
          if (entry && entry.favorite !== false) stars.add(id);
          else stars.delete(id);
          if (entry?.note) notes.add(id);
          else notes.delete(id);
        }
        return [stars, notes];
      }, [overview, annotations]);
      const moment = value => { setDateFilter(""); return since === value ? "" : value; };
      const sourceLink = detail && /^[a-z0-9-]{1,100}$/i.test(externalId(detail)) &&
        (detail.source === "chatgpt" ? "https://chatgpt.com/c/" + externalId(detail) :
          detail.source === "claude" ? "https://claude.ai/chat/" + externalId(detail) :
            detail.source === "deepseek" ? "https://chat.deepseek.com/a/chat/s/" + externalId(detail) : null);

      return h("section", { className: "dpm", ref: panel },
        h("style", null, css),
        extractTarget && h(DistillDialog,{id:extractTarget.id,queue:extractTarget.queue,started:task.started,close:()=>extractToSearch(null)}),
        citation && h(citation.full?SessionDialog:Context, { citation, close: () => openEvidence(null) }),
        h("datalist", { id: "dpm-paths" }, overview?.recapProjects?.map(path => h("option", { key: path, value: path }))),
        h("header", { className: "dpm-header dpm-row" },
          h("div", null, h("h1", null, pluginName)),
          h("details",{className:"dpm-more pm-settings",onKeyDown:e=>{
            if(e.key==="Escape") e.currentTarget.open=false;
          }},h("summary",null,"管理"),
            h("div",{onClick:e=>{e.currentTarget.parentElement.open=false;}},
              h("button",{disabled:busy,onClick:()=>action(rescan)},"刷新会话库"),
              h("button",{onClick:()=>setImportSource("chatgpt")},"会话来源"),
              h("button",{onClick:()=>setView("backup")},"数据管理"),
              h("button",{onClick:()=>setView("ask")},"历史问答"),
              h("button",{onClick:()=>setView("legacy")},"旧版问答")))),
        h("nav", { className: "dpm-navigation dpm-row", "aria-label": pluginName + "视图" },
          sections.map(group => h("button",{ key:group[0][0], "aria-pressed":activeGroup===group,
            onClick:()=>setView(group[0][0]) },group[0][1],group[0][0]==="library" && overview && h("small",null,overview.overall)))),
        task.bar,
        note && h(Note,{...note, close:()=>output(null)}),
        ["topics","cases","review","about","queue","routines"].includes(view) &&
          h(Desk,{key:view,view,version:version+dayKey,open:openEvidence,create:insights.create,navigate:setView,output}),
        overview?.scan?.active && view === "library" && h("small", { role: "status" },"正在更新会话…"),
        overview?.scan?.error && h("small", { role: "alert" }, overview.scan.error),
        view === "backup" && h(React.Fragment, null,
          settings.value ? h(Automation, { refresh, settings: auto ?? settings.value, update: configure }) : h("p", null, settings.error || "读取设置…"),
          h(Storage, { refresh }), h(Backup, { restored })),
        auto?.sources.length > 0 && view !== "backup" && (auto.paused || autoMessage) && h("small", { role: "status" },
          auto.paused ? "自动分析已暂停，请在数据管理中重新授权。" : autoMessage),
        view === "discover" && h(Discoveries, insights),
        view === "profile" && h(Profile, { version, open: openEvidence,
          project: path => { setRecapProject(path); setView("recap"); } }),
        h(Instructions,{active:view==="instructions",open:openEvidence,task,version:version+":"+task.revision}),
        h(ExtractionBoard,{active:view==="distill"||view==="preferences",preferences:view==="preferences",go:setView,version,scanRevision:scanRevision+task.revision,running:task.running,extract:extractToSearch,open:openEvidence}),
        view === "home" && (overview ? h(ContextSearch,{key:version,revision:task.revision,overview,open:openEvidence,showSources:()=>setImportSource("chatgpt")}) :
          h("p",null,library.error || "正在读取会话…")),
        view === "ask" && (overview ? h(AskHistory,{open:openEvidence,create:insights.create,returnAnswer,projects:overview.projects,browse,
          overview,showSources:()=>setImportSource("chatgpt")}) : h("p",null,library.error || "正在读取会话…")),
        view === "legacy" && overview && h(React.Fragment,null,h("h2",null,"旧版问答"),
          h(LegacyHistory,{open:openEvidence,projects:overview.projects,browse})),
        view === "overview" && (overview ? h(Overview, { desk, onHandled, overview, insights, browse, navigate: setView, showSources: () => setImportSource("chatgpt"),
          project: path => { setRecapProject(path); setView("recap"); } }) : h("p", null, library.error || "正在汇总会话…")),
        h("div", { hidden: view !== "memory" && view !== "extract" },
          h(Memory, { output, extracting: view === "extract", navigate: setView, seed, clearSeed: () => setSeed(null), version: version + ":" + review, counts: overview?.counts ?? {}, target: memoryTarget,
            clearTarget: () => setMemoryTarget(null), open: openEvidence, changed: refresh })),
        h("div", { className: "dpm-recap-view", hidden: view !== "recap" },
          overview && h(Recap, { completions, active: view === "recap", create: insights.create, scanning: overview.scan?.active, browse, version, project: recapProject || overview.defaultProject || "",
            projects: overview.recapProjects ?? [], chooseProject: setRecapProject, open: openEvidence }),
          !overview && h("p", { className: "dpm-empty-line", role: library.error ? "alert" : "status" }, library.error || "正在读取项目…")),
        view === "library" && h(React.Fragment, null,
        selected && h("button", { className: "pm-return", onClick: () => setSelection(null) }, "← 返回会话列表"),
        overview && h("details", { className: "pm-inbox-chart" }, h("summary", null, "会话活动与来源"), h(Activity, { info: overview.dashboard, browse })),
        dateFilter && h("button", { className: "pm-date-filter", onClick: () => filter(setDateFilter, "") }, dateFilter, " ×"),
        h("form", { className: "dpm-search dpm-row", onSubmit: event => {
          event.preventDefault(); filter(setSubmitted, query.trim());
        } },
          h("input", { type: "search", value: query, maxLength: 240, "aria-label": "搜索会话",
            placeholder: "搜标题、项目或一句原话", onChange: e => {
              setQuery(e.target.value); if (!e.target.value) filter(setSubmitted, "");
            } }),
          h("button", { className: "dpm-primary", disabled: !query.trim() }, active.loading && submitted ? "检索中…" : "搜索")),
        h("div", { className: "dpm-controls" },
          h("div", { className: "dpm-row dpm-filters" },
            h("select", { value: source, "aria-label": "会话来源筛选", onChange: e => filter(setSource, e.target.value) },
              h("option", { value: "" }, "全部来源"),
              ...Object.entries(sources).map(([key, item]) => h("option", { key, value: key }, item.name))),
            h("button", { "aria-pressed": saved, onClick: () => filter(setSaved, !saved) }, "收藏"),
            h("button", { "aria-pressed": noted, onClick: () => filter(setNoted, !noted) }, "有笔记"),
            h("select", { value: project, "aria-label": "项目或工作区", onChange: e => filter(setProject, e.target.value) },
              h("option", { value: "" }, "全部项目"),
              (overview?.projects ?? []).map(path => h("option", { key: path, value: path, title: path }, projectLabel(path)))),
            h("button", { "aria-pressed": !!since && since === recent(6), onClick: () => filter(setSince, moment(recent(6))) }, "近 7 天"),
            h("button", { "aria-pressed": !!since && since === recent(29), onClick: () => filter(setSince, moment(recent(29))) }, "近 30 天"),
            (source || saved || noted || dateFilter || since || project) && h("button", { onClick: () => {
              setSource(""); setSaved(false); setNoted(false); setDateFilter(""); setSince(""); filter(setProject, "");
            } }, "清除筛选"))),
        (error || active.error || library.error) && h("p", { className: "dpm-error", role: "alert" }, error || active.error || library.error),
        status && h("p", { className: "dpm-status", role: "status" }, status),
        overview && !overview.dshAvailable && h("p", { className: "dpm-error" }, "当前配置未提供 DSH 会话查询服务。"),
        h("div", { className: "dpm-grid", "data-reading": !!selected },
          h("section", { className: "dpm-column", "aria-label": "会话列表" },
            h("div", { className: "dpm-column-head" },
              h("h2", null, submitted ? "搜索结果" : noted ? "有笔记的会话" : saved ? "收藏的会话" : currentSource || "最近会话"),
              h("small", { role: "status" }, active.loading ? "正在读取…" : count == null ? "" : count + " 个会话"),
              submitted && active.value && h("div", { className: "dpm-search-meta" },
                "已检索 ", active.value.dshScanned + active.value.importsScanned, " 个会话",
                (active.value.dshSkipped + active.value.externalSkipped) ? " · " + (active.value.dshSkipped + active.value.externalSkipped) + " 个读取失败" : "")),
            h("div", { className: "dpm-list", ref: list }, rows.map(row =>
              h("article", { className: "dpm-list-item", key: row.id, "data-selected": selected?.id === row.id },
                h("button", { className: "dpm-session", onClick: () => select(row, row.hits?.[0]?.position),
                  "aria-pressed": selected?.id === row.id },
                  h("strong", null, h(Highlight, { text: submitted ? row.title : desk.value?.titles[row.id] || row.title, query: submitted }), savedIds.has(row.id) && h("span", { className: "dpm-star", title: "已收藏" }, " ★"),
                    drafts.has(row.id) ? h("small", null, " · 草稿") : notedIds.has(row.id) && h("small", null, " · 笔记")),
                  h("span", { className: "dpm-row dpm-meta" }, h(Source, { id: row.source }),
                    row.local && h("small", null, "本机"), h("time", null, day(row.at)), row.project && h("span", { title: row.project }, projectLabel(row.project)),
                    !!row.processed && h("span", { className: "dpm-processed" }, "已处理 " + row.processed + " 条"))),
                submitted && h("div", { className: "dpm-hits" }, row.hits.map(match =>
                  h("button", { key: match.position, onClick: () => select(row, match.position),
                    "aria-pressed": selected?.id === row.id && selected?.position === match.position },
                    h("span", null, match.role === "user" ? "提问" : "回复"),
                    h("span", null, h(Highlight, { text: match.text, query: submitted }))))))),
              !rows.length && !active.loading && !active.error && !active.value?.scan?.active && h("div", { className: "dpm-empty" },
                h("strong", null, submitted ? "没有找到相关会话" : noted ? "没有符合条件的笔记" : saved ? "还没有收藏" : "这里还没有会话"),
                h("p", null, submitted ? "试试更短的关键词，或清除当前筛选。" :
                  noted ? "打开会话后可直接添加笔记。" : saved ? "在会话详情里点收藏，就能在这里找到它。" :
                    (source === "claude-code" || source === "codex") ? "已自动检查默认目录。可在「会话来源」查看路径和识别状态。" :
                    source && source !== "dsh" ? "导入导出包后，正文会出现在搜索中。" : "调整筛选条件，或导入其他来源的会话。"),
                !submitted && !saved && !noted && source !== "dsh" && h("button", { onClick: () => setImportSource(source || "chatgpt") }, source === "claude-code" || source === "codex" ? "查看来源" : "导入会话"))),
            h(Pager, { offset, total: count ?? 0, move: next => { returnPosition.current = null; setSelection(null); setOffset(next); } })),
          selected && h("section", { className: "dpm-column dpm-reader", "aria-label": "会话详情" },
            detail ? h(React.Fragment, null,
              h("div", { className: "dpm-column-head dpm-detail-head" },
                h("h2", null, detail.title),
                h("div", { className: "dpm-row dpm-meta" }, h(Source, { id: detail.source }), h("time", null, day(detail.at)),
                  detail.project && h("span", { title: detail.project }, projectName(detail.project)), h("span", null, detail.messages, " 条消息")),
                h("div", { className: "dpm-row dpm-detail-actions" },
                  h("button", { onClick: () => { setMemoryTarget(detail); setView("extract"); } }, "提炼此会话"),
                  h("button", { className: "pm-close-reader", onClick: () => setSelection(null) }, "收起原文"),
                  detail.source === "dsh" && h("button", { className: "dpm-primary", onClick: () => action(() => openDsh(externalId(detail))) }, "打开原会话 ↗"),
                  sourceLink && h("a", { className: "dpm-button", href: sourceLink, target: "_blank", rel: "noreferrer" }, "打开原会话 ↗"),
                  h("button", { disabled: busy, "aria-pressed": favorite,
                    onClick: () => saveAnnotation({ favorite: !favorite }) }, favorite ? "★ 已收藏" : "☆ 收藏"),
                  h("button",{disabled:task.running,onClick:()=>extractToSearch({id:detail.id})},"提炼搜索摘要"),
                  !draft && h("button", { onClick: () => draftFor(detail.id, {
                    original: annotation?.note ?? "", text: annotation?.note ?? "" }) }, annotation?.note ? "编辑笔记" : "添加笔记"),
                  detail.source !== "dsh" && !detail.local && h("button", { disabled: busy, onClick: () => setAssignProject(detail.project) }, "设置项目"),
                  detail.source !== "dsh" && !detail.local && h("button", { disabled: busy, className: "dpm-quiet", onClick: () => {
                    if (window.confirm("移除导入会话及其收藏、笔记和草稿？已提炼的记忆、版本和引用摘录仍将保留。")) action(async () => {
                      await call("remove", { id: detail.id }); draftFor(detail.id, null); resetSelection(); refresh();
                    });
                  } }, "移除导入记录"))),
              h("div", { className: "dpm-transcript", ref: reader },
                !selected?.position && detail.overview && h(SessionOverview, { id: detail.id, info: detail.overview,
                  open: position => setSelection({ id: detail.id, position }) }),
                assignProject !== null && h("form", { className: "dpm-note dpm-row", onSubmit: event => {
                  event.preventDefault();
                  action(async () => {
                    await call("assign-project", { id: detail.id, project: assignProject });
                    setAssignProject(null); refresh();
                  });
                } },
                  h("input", { value: assignProject, "aria-label": "项目标签", placeholder: "项目标签", maxLength: 160,
                    onChange: e => setAssignProject(e.target.value) }),
                  h("button", { disabled: busy }, "保存项目"),
                  h("button", { type: "button", onClick: () => setAssignProject(null) }, "取消")),
                draft ? h("form", { className: "dpm-note", onSubmit: event => {
                  event.preventDefault();
                  saveAnnotation({ noteOnly: true, original: draft.original, note: draft.text });
                } },
                  h("label", null, "会话笔记", h("textarea", { value: draft.text, disabled: busy, maxLength: 2000,
                    onChange: e => draftFor(detail.id, { ...draft, text: e.target.value }) })),
                  h("small", null, "切换会话会保留草稿，关闭插件前请保存。"),
                  h("div", { className: "dpm-row" }, h("button", { className: "dpm-primary", disabled: busy }, "保存笔记"),
                    h("button", { type: "button", disabled: busy, onClick: () => draftFor(detail.id, null) }, "取消"))) :
                  annotation?.note && h("aside", { className: "dpm-note" }, h("strong", null, "会话笔记"), h("p", null, annotation.note)),
                detail.rows.map(message => h("section", { className: "dpm-message", key: message.position,
                  ref: selected?.position === message.position ? hit : null, "data-hit": selected?.position === message.position },
                  h("div", { className: "dpm-row dpm-message-head" },
                    h("strong", null, message.role === "user" ? "你" : "助手"),
                    h("small", null, "#", message.position),
                    h("button", { onClick: () => {
                      setSeed({ id: "", category: "experience", title: detail.title.slice(0, 120),
                        detail: message.text.slice(0, 600), clipped: message.text.length > 600,
                        ref: { sessionId: detail.id, position: message.position } });
                      setView("memory");
                    } }, "存为记忆"),
                    h("button", { onClick: () => action(async () => {
                      await navigator.clipboard.writeText(message.text); setStatus("已复制消息 #" + message.position);
                    }) }, "复制")),
                  h("div", { className: "dpm-message-text" }, h(Highlight, { text: message.text, query: submitted })),
                  message.clipped && h("small", null, "长消息仅预览前 32,000 字。")))),
              h(Pager, { offset: detail.offset, total: detail.messages,
                move: next => setSelection({ id: detail.id, offset: next }) })) :
              h("div", { className: "dpm-empty" }, reading.error || (reading.loading ? "正在打开会话…" : "选择一个会话查看原文。"))))),
        importSource && h(ImportDialog, { directories: overview?.localDirectories, rescan, initialSource: importSource, counts: overview?.counts ?? {},
          includeImports: overview?.includeImports, close: () => setImportSource(""), changed: refresh,
          imported: (id, info) => {
            setImportSource(""); setStatus(importSummary(info));
            setView("library"); setDateFilter(""); setSaved(false); setNoted(false); setProject(""); setSince(""); setQuery(""); setSubmitted(""); filter(setSource, id); refresh();
          } }));
    }

    const css = `
      .pm-pref,.pm-pref-card,.pm-pref-edit {display:grid;gap:12px;min-width:0}
      .pm-pref {max-width:900px;margin:18px auto}
      .pm-pref-card {border:1px solid var(--pm-line);border-radius:12px;padding:16px;overflow-wrap:anywhere}
      .pm-pref-card p,.pm-pref-card h3 {margin:0;line-height:1.6}
      .pm-pref-card strong {color:var(--pm-accent)}
      .pm-pref summary {cursor:pointer;color:var(--pm-muted)}
      .pm-pref-edit label {display:grid;gap:5px}
      .pm-pref input,.pm-pref select {max-width:100%;min-width:0}
      .dpm .pm-pref input[type=checkbox] {appearance:auto;accent-color:var(--pm-accent);width:16px;height:16px;padding:0;margin:0;flex:none}

      .dpm {
        --pm-paper: var(--dsw-alias-bg-layer-1, Canvas);
        --pm-text: var(--dsw-alias-label-primary, CanvasText);
        --pm-muted: var(--dsw-alias-label-secondary, GrayText);
        --pm-line: var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 15%, Canvas));
        --pm-accent: #315bc2;
        --pm-wash: color-mix(in srgb, var(--pm-accent) 9%, var(--pm-paper));
        color:var(--pm-text);box-sizing:border-box;height:100%;min-height:0;overflow:auto;
        padding:clamp(14px, 2vw, 24px);display:flex;flex-direction:column;gap:12px;
        font-family:inherit;font-size:13px;line-height:1.5;
      }
      .dpm *, .dpm-dialog * {box-sizing:border-box}
      .dpm h1,.dpm h2,.dpm-dialog h2 {margin:0;color:var(--pm-text);line-height:1.25}
      .dpm h1 {font-size:19px;font-weight:650}
      .dpm h2,.dpm-dialog h2 {font-size:16px;overflow-wrap:anywhere}
      .dpm small,.dpm-dialog small,.dpm-meta,.dpm-search-meta {color:var(--pm-muted);font-size:12px}
      .dpm-row {display:flex;align-items:center;flex-wrap:wrap;gap:8px}
      .dpm-navigation {border-bottom:1px solid var(--pm-line);gap:15px}
      .dpm .dpm-navigation button {border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;
        color:var(--pm-muted);padding:8px 2px;margin-bottom:-1px}
      .dpm .dpm-navigation button[aria-pressed=true] {border-bottom-color:var(--pm-accent);color:var(--pm-text);font-weight:600}
      .dpm-navigation small {margin-inline-start:6px}
      .dpm-recap {width:100%;max-width:1080px;display:grid;align-content:start;gap:14px;margin-inline:auto}
      .dpm-recap-top {justify-content:space-between;gap:12px}
      .dpm-recap-top small {display:block;margin-top:3px}
      .dpm-recap-top select {min-width:140px;max-width:100%}
      .dpm-generate,.dpm-draft {border:1px solid var(--pm-line);background:var(--pm-paper);border-radius:10px;padding:12px 14px}
      .dpm-generate {background:color-mix(in srgb, var(--pm-accent) 4%, var(--pm-paper))}
      .dpm-generate > div {flex:1}
      .dpm-generate small {display:block;margin-top:2px}
      .dpm-generate input,.dpm-draft-check input {padding:0;margin:0;accent-color:var(--pm-accent)}
      .dpm-draft {display:grid;gap:10px}
      .dpm-draft-submit {justify-content:flex-end;position:sticky;bottom:0;z-index:1;
        padding:8px 0 2px;background:var(--pm-paper);border-top:1px solid var(--pm-line)}
      .dpm-draft-item {display:grid;gap:7px;border-top:1px solid var(--pm-line);padding-top:10px}
      .dpm-draft-item textarea {width:100%;resize:vertical}
      .dpm-draft-check {color:var(--pm-muted);font-size:12px}
      .dpm-previous {padding:8px 10px;background:var(--pm-wash);border-radius:7px}
      .dpm-previous p {margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere}
      .dpm-recap-card p {margin:4px 0 6px;white-space:pre-wrap}
      .dpm-card-date {color:var(--pm-muted);font-size:11px}
      .dpm-empty-line {color:var(--pm-muted);margin:8px 0}
      .dpm-evidence {font-size:12px}
      .dpm-evidence summary {cursor:pointer;color:var(--pm-muted);padding-block:3px}
      .dpm-citation {padding:7px 0}
      .dpm-citation small {display:flex;margin:4px 0}
      .dpm-citation blockquote {margin:4px 0;padding-left:8px;border-left:2px solid var(--pm-line);
        color:var(--pm-muted);white-space:pre-wrap;overflow-wrap:anywhere;max-height:124px;overflow:auto}
      .dpm .dpm-remove-card {padding:3px 0;background:none;border:0;color:var(--pm-muted);font-size:11px}
      .dpm-more {position:relative}
      .dpm-more summary {cursor:pointer;padding:7px 9px;color:var(--pm-muted)}
      .dpm-more > div {position:absolute;right:0;top:100%;z-index:3;white-space:nowrap;padding:4px;
        background:var(--pm-paper);border:1px solid var(--pm-line);border-radius:8px}
      .dpm-more button {border-color:transparent}
      .dpm-header,.dpm-dialog-head {justify-content:space-between;gap:12px}
      .dpm button,.dpm input,.dpm select,.dpm textarea,.dpm-button {
        font:inherit;color:inherit;background:var(--pm-paper);border:1px solid var(--pm-line);border-radius:9px;padding:7px 11px;min-width:0;
      }
      .dpm button,.dpm-button {cursor:pointer;text-decoration:none}
      .dpm button:hover:not(:disabled),.dpm-button:hover {background:var(--pm-wash)}
      .dpm button:disabled {opacity:.5;cursor:default}
      .dpm button[aria-pressed=true] {background:var(--pm-wash);border-color:color-mix(in srgb, var(--pm-accent) 42%, var(--pm-line))}
      .dpm button.dpm-primary {background:var(--pm-accent);color:white;border-color:transparent;font-weight:600}
      .dpm button.dpm-primary:hover:not(:disabled) {background:color-mix(in srgb, var(--pm-accent) 89%, black)}
      .dpm .dpm-icon {min-width:34px;font-size:17px;line-height:17px}
      .dpm :focus-visible {outline:2px solid var(--pm-accent);outline-offset:2px}
      .dpm-search {padding:7px;border:1px solid var(--pm-line);border-radius:13px;background:var(--pm-paper)}
      .dpm-search input {flex:1;min-height:36px;border-color:transparent;background:transparent}
      .dpm-search button {min-width:70px;min-height:36px}
      .dpm-candidates,.dpm-batch {display:grid;gap:10px}
      .dpm-candidate-toolbar {align-items:center}
      .dpm-candidate-toolbar h3 {margin:0}
      .dpm-candidate-toolbar > button:last-child {margin-left:auto}
      .dpm-batch-scope {color:var(--pm-muted);margin:0;font-size:12px}
      .dpm-candidate-grid {display:grid;grid-template-columns:minmax(240px, .95fr) minmax(0, 1.35fr);gap:12px;align-items:start}
      .dpm-candidate-list,.dpm-candidate-preview,.dpm-batch-group {border:1px solid var(--pm-line);border-radius:10px;background:var(--pm-paper)}
      .dpm-candidate-list {padding:5px;max-height:68vh;overflow:auto}
      .dpm-candidate-list > p {padding:6px 10px}
      .dpm-candidate-preview {padding:12px;min-width:0}
      .dpm-candidate-preview h3,.dpm-session-overview h3,.dpm-batch h3 {font-size:14px;margin:0 0 6px}
      .dpm-candidate-row {display:flex;gap:6px;align-items:flex-start;padding:4px 5px;border-radius:8px}
      .dpm-candidate-row[data-current=true] {background:var(--pm-wash)}
      .dpm-candidate-row > input {margin-top:9px;accent-color:var(--pm-accent)}
      .dpm .dpm-candidate-row > button {flex:1;display:grid;gap:3px;text-align:left;background:none;border-color:transparent;padding:4px}
      .dpm-candidate-row strong {overflow-wrap:anywhere}
      .dpm-session-overview,.dpm-instruction-preview {border-top:1px solid var(--pm-line);margin-top:9px;padding-top:9px;overflow-wrap:anywhere}
      .dpm-overview-part,.dpm-batch-quote {margin-top:8px}
      .dpm-session-overview blockquote,.dpm-batch-quote blockquote {white-space:pre-wrap;overflow-wrap:anywhere;
        margin:4px 0;padding-left:9px;border-left:2px solid var(--pm-line)}
      .dpm-session-overview summary,.dpm-batch-group summary,.dpm-input-sessions summary {cursor:pointer}
      .dpm-session-overview details blockquote {max-height:220px;overflow:auto}
      .dpm-session-overview details {margin:4px 0;background:var(--pm-wash);padding:6px 8px;border-radius:6px}
      .dpm-session-overview .dpm-overview-part button,.dpm-batch-quote button {padding:3px 6px;font-size:12px}
      .dpm-transcript .dpm-session-overview {margin:0 0 12px;padding:10px;border:1px solid var(--pm-line);border-radius:8px}
      .dpm-batch-group,.dpm-input-sessions {padding:8px 10px;overflow-wrap:anywhere}
      .dpm-input-sessions {border:1px solid var(--pm-line);border-radius:8px}
      .dpm-input-sessions > div {padding:4px 0}
      .dpm-confirm-box {max-width:none}
      .dpm-memory {max-width:1050px;margin:0 auto;display:grid;gap:13px}
      .dpm-memory-head {justify-content:space-between}
      .dpm-memory-grid {display:grid;grid-template-columns:145px minmax(0,1fr);gap:14px;align-items:start}
      .dpm-memory-types {display:grid;gap:4px;padding:5px;border:1px solid var(--pm-line);border-radius:9px}
      .dpm-memory-types button {display:flex;justify-content:space-between;align-items:center;border-color:transparent;text-align:left}
      .dpm-memory-list {display:grid;gap:8px;min-width:0}
      .dpm-memory-search {width:100%}
      .dpm-memory-card,.dpm-memory-empty,.dpm-prepare {border:1px solid var(--pm-line);border-radius:10px;
        background:var(--pm-paper);padding:14px}
      .dpm-memory-empty {padding:22px}
      .dpm-memory-card h3,.dpm-memory-empty h3 {font-size:15px;margin:0 0 5px}
      .dpm-memory-card p,.dpm-memory-empty p {margin:0 0 8px;white-space:pre-wrap;overflow-wrap:anywhere}
      .dpm-memory-empty p {color:var(--pm-muted);margin:0}
      .dpm-memory-card-head {justify-content:space-between;margin-bottom:6px}
      .dpm-memory-kind {font-size:11px;font-weight:600;border-radius:5px;padding:1px 6px;background:var(--pm-wash)}
      .dpm-memory-kind[data-kind=experience] {background:color-mix(in srgb,#5379d9 12%,var(--pm-paper))}
      .dpm-memory-kind[data-kind=rule] {background:color-mix(in srgb,#ba7a3a 14%,var(--pm-paper))}
      .dpm-memory-kind[data-kind=reusable] {background:color-mix(in srgb,#418c70 13%,var(--pm-paper))}
      .dpm-memory-card-actions {align-items:flex-start}
      .dpm-memory-card-actions > button {font-size:12px;padding:3px 6px}
      .dpm-memory-card-actions > .dpm-evidence[open] {flex-basis:100%}
      .dpm-memory-card-actions .dpm-more summary {padding:3px 4px;font-size:12px}
      .dpm-more-cards {justify-self:start}
      .dpm-memory-edit {display:grid;gap:8px}
      .dpm-memory-edit textarea {resize:vertical}
      .dpm-prepare {display:grid;gap:10px;max-width:680px}
      .dpm-prepare > label:first-child {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
      .dpm-prepare p {margin:0;color:var(--pm-muted)}
      .dpm-processed {color:var(--pm-accent)}
      .dpm-directory {display:grid;gap:5px;margin:0 0 12px}
      .dpm-controls {display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
      .dpm-filters button {display:flex;align-items:center;gap:6px;font-size:12px}
      .dpm-filters select {font-size:12px;max-width:190px}
      .dpm-source {display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
      .dpm-dot {width:7px;height:7px;border-radius:50%;display:inline-block;flex:none}
      .pm-finding {overflow-wrap:anywhere;border-top:1px solid var(--pm-line);padding-top:10px}
      .pm-finding summary {cursor:pointer}
      .pm-finding strong {color:var(--pm-accent)}
      .pm-finding .dpm-row {margin:8px 0}
      .pm-home,.pm-block {display:grid;gap:12px;min-width:0;align-content:start}
      .pm-columns {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:14px}
      .pm-block {border:1px solid var(--pm-line);border-radius:12px;padding:14px}
      .pm-compare summary {cursor:pointer}
      .pm-compare .pm-columns {margin-bottom:10px}
      .pm-compare p {white-space:pre-wrap}
      .pm-compare form {min-width:0}
      .pm-attention p {margin:5px 0}
      .pm-brief {overflow-wrap:anywhere}
      .pm-brief .pm-block {background:var(--pm-wash);gap:8px}
      .pm-brief p {margin:5px 0}
      .pm-brief summary {cursor:pointer}
      .pm-profile {overflow-wrap:anywhere}
      .pm-metrics {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,135px),1fr));gap:8px}
      .pm-metrics .pm-block {gap:4px}
      .pm-metrics b {font-size:24px;font-variant-numeric:tabular-nums}
      .pm-summary {background:var(--pm-wash)}
      .pm-summary p {margin:0;line-height:1.7}
      .dpm .pm-distribution {display:grid;grid-template-columns:minmax(0,1fr) auto;text-align:left;gap:4px 12px;border:0}
      .pm-distribution meter {width:100%;grid-column:1/-1}
      .pm-block h3 {margin:0;font-size:15px}
      .pm-between {justify-content:space-between}
      .dpm .pm-line {display:flex;justify-content:space-between;align-items:center;gap:10px;text-align:left;border:none;min-width:0}
      .pm-line>span:first-child {overflow:hidden;white-space:nowrap;text-overflow:ellipsis;flex:1}
      .pm-project>button:first-child {margin-right:auto;max-width:100%}
      .dpm .pm-notice {background:var(--pm-wash);padding:12px;text-align:left}
      .pm-bars {display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:3px}
      .pm-bars[data-span="365"] {grid-template-rows:repeat(7,12px);gap:2px}
      .dpm .pm-bars button {display:flex;flex-direction:column;justify-content:end;align-items:center;min-width:0;min-height:0;gap:4px;padding:0;border:none;border-radius:3px}
      .dpm .pm-bars button:hover {background:var(--pm-wash);outline:1px solid var(--pm-accent)}
      .pm-stack {height:78px;display:flex;width:80%;max-width:35px;flex-direction:column-reverse;border-radius:4px;overflow:hidden}
      .pm-bars small {font-size:11px;white-space:nowrap}
      .dpm-grid {display:grid;grid-template-columns:minmax(240px, 1fr) minmax(0, 1.75fr);flex:1;min-height:360px;gap:12px}
      .dpm-grid[data-reading=false] {grid-template-columns:minmax(0,1fr)}
      .dpm-column {min-height:0;min-width:0;border:1px solid var(--pm-line);border-radius:13px;background:var(--pm-paper);
        display:flex;flex-direction:column;overflow:hidden}
      .dpm-column-head {padding:14px 15px;border-bottom:1px solid var(--pm-line);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .dpm-column-head h2 {flex:1}
      .dpm-search-meta {width:100%}
      .dpm-list,.dpm-transcript {min-height:0;flex:1;overflow:auto;overscroll-behavior:contain;scroll-padding:16px}
      .dpm-list {padding:6px}
      .dpm-list-item {border-radius:9px;border:1px solid transparent;margin:3px 0}
      .dpm-list-item[data-selected=true] {background:var(--pm-wash);border-color:color-mix(in srgb, var(--pm-accent) 28%, var(--pm-line))}
      .dpm-list-item button.dpm-session {width:100%;display:grid;gap:6px;text-align:left;border:0;background:transparent;
        padding:11px;overflow-wrap:anywhere}
      .dpm-list-item button.dpm-session:hover {background:var(--pm-wash)}
      .dpm-session strong {font-weight:650;line-height:1.35}
      .dpm-star {color:var(--pm-accent)}
      .dpm-meta {gap:7px 10px}
      .dpm-meta > span[title] {max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dpm-hits {display:grid;gap:4px;padding:0 8px 8px}
      .dpm-hits button {display:grid;grid-template-columns:auto minmax(0,1fr);text-align:left;align-items:start;gap:7px;
        font-size:12px;line-height:1.45;padding:6px}
      .dpm-hits button span:first-child {color:var(--pm-muted)}
      .dpm-hits button span:last-child {display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
      .dpm mark {background:color-mix(in srgb, #fbc440 44%, var(--pm-paper));color:var(--pm-text);border-radius:2px}
      .dpm-detail-head {display:grid;gap:8px}
      .dpm-detail-head h2 {font-size:16px}
      .dpm-detail-actions button,.dpm-detail-actions a {font-size:12px;padding:5px 8px}
      .dpm-detail-actions .dpm-quiet {color:var(--pm-muted)}
      .dpm-transcript {padding:14px;display:block}
      .dpm-message,.dpm-note {padding:12px 13px;border:1px solid var(--pm-line);border-radius:10px;margin:0 0 10px}
      .dpm-message[data-hit=true],.dpm-note {background:var(--pm-wash)}
      .dpm-message[data-hit=true] {border-color:var(--pm-accent)}
      .dpm-message-head {font-size:12px;margin-bottom:9px}
      .dpm-message-head button {margin-left:auto;padding:3px 7px}
      .dpm-message-text,.dpm-note p {font-size:13px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}
      .dpm-note textarea {display:block;width:100%;min-height:90px;margin:6px 0;resize:vertical}
      .dpm-pager {justify-content:center;border-top:1px solid var(--pm-line);font-size:12px;padding:8px;color:var(--pm-muted)}
      .dpm-pager button {padding:3px 7px}
      .dpm-empty {display:grid;justify-items:start;align-content:start;gap:6px;padding:20px;color:var(--pm-muted);font-size:13px}
      .dpm-empty p {margin:0 0 4px}
      .dpm-error,.dpm-status {padding:8px 12px;margin:0;border-radius:7px;background:var(--pm-wash);font-size:13px}
      .dpm-error {border-inline-start:3px solid #ca6950}
      .dpm-dialog {width:min(600px,calc(100% - 32px));max-height:90vh;overflow:auto;
        color:var(--pm-text);background:var(--pm-paper);border:1px solid var(--pm-line);border-radius:16px;padding:20px}
      .dpm-dialog::backdrop {background:#13182c65}
      .dpm-dialog p,.dpm-dialog a {font-size:13px}
      .dpm-dialog a {color:var(--pm-accent)}
      .dpm-auto-dir {border-bottom:1px solid var(--pm-line);padding:8px 0;overflow-wrap:anywhere}
      .dpm-import-sources {display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:7px;margin:14px 0}
      .dpm-import-sources button {display:grid;justify-items:start;gap:5px;font-size:13px}
      .dpm-file {border:1px dashed var(--pm-line);background:var(--pm-wash);padding:15px;margin:12px 0;
        display:grid;gap:8px;border-radius:10px;cursor:pointer}
      .dpm-file input {width:100%;font-size:12px}
      .dpm-import-actions input {flex:1}
      .dpm-import-preview {border:1px solid var(--pm-line);border-radius:9px;padding:12px;margin-top:12px;overflow-wrap:anywhere}
      .dpm-import-preview ul {font-size:13px}
      .dpm-privacy {border-top:1px solid var(--pm-line);margin-top:15px;padding-top:12px;display:flex;align-items:flex-start;gap:8px;font-size:13px}
      .dpm-privacy small {display:block;margin-top:4px}
      .dpm {container:memory-panel / inline-size;scroll-padding-top:54px}
      .dpm > :not(.dpm-grid) {flex-shrink:0}
      .dpm .dpm-navigation {position:sticky;top:0;z-index:3;background:var(--pm-paper);flex-wrap:nowrap;
        gap:clamp(8px,2cqw,24px)}
      .dpm .dpm-navigation button {white-space:nowrap;padding:8px 4px}
      .dpm .dpm-navigation button[aria-pressed=true] {border-radius:0;color:var(--pm-accent);background:transparent}
      .dpm .pm-link {color:var(--pm-accent);background:transparent;border:0;padding:4px;font-size:12px;overflow-wrap:anywhere}
      .pm-analysis {display:grid;gap:9px;padding:12px;border:1px solid var(--pm-line);border-radius:10px;min-width:0;overflow-wrap:anywhere;background:var(--pm-paper)}
      .pm-analysis .pm-inputs {max-height:37vh;overflow:auto;overscroll-behavior:contain}
      .pm-analysis p {white-space:pre-wrap;margin:6px 0;line-height:1.6}
      .pm-analysis .pm-inputs article {padding:8px;border-bottom:1px solid var(--pm-line)}
      .pm-ask {display:grid;gap:10px;min-width:0}
      .pm-ask select {max-width:145px}
      .pm-ask input {min-width:0}
      .pm-ask pre,.pm-note textarea {white-space:pre-wrap;overflow-wrap:anywhere;max-height:42vh;overflow:auto;width:100%}
      .pm-quote,.pm-topic {border-top:1px solid var(--pm-line);padding:10px 0;overflow-wrap:anywhere;min-width:0}
      .pm-topic summary {cursor:pointer;line-height:1.7}
      .pm-topic-overview {display:grid;gap:10px;background:var(--pm-wash);border-radius:10px;padding:12px;margin:10px 0}
      .pm-topic-overview:empty {display:none}
      .pm-quote p,.pm-topic p,.pm-last {line-height:1.65;margin:5px 0;white-space:pre-wrap;overflow-wrap:anywhere}
      .pm-quote .pm-quote {background:var(--pm-wash);padding:10px}
      .pm-last {color:var(--pm-muted);font-size:13px}
      .pm-workspace .pm-block {width:100%;min-width:0;box-sizing:border-box}
      .pm-workspace .pm-topic {padding:12px 0}
      .pm-note textarea {min-height:250px;resize:vertical}
      .pm-board {display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);align-items:start;gap:16px}
      .pm-board:has(.pm-stack-col:empty) {grid-template-columns:minmax(0,1fr)}
      .pm-stack-col:empty {display:none}
      .pm-stack-col {display:grid;gap:14px;min-width:0}
      .pm-dashboard .pm-block {gap:9px;overflow-wrap:anywhere}
      .pm-dashboard .dpm-search {padding:4px}
      .pm-dashboard .dpm-search:focus-within {border-color:var(--pm-accent)}
      .pm-dashboard .dpm-search input:focus-visible {outline-offset:-1px}
      .pm-welcome {padding:22px;background:var(--pm-wash)}
      .pm-welcome p {margin:0}
      .pm-week {background:var(--pm-wash);border-radius:10px;padding:8px 14px;column-gap:12px}
      .pm-week .pm-link {margin-left:auto}
      .dpm .pm-top-project {max-width:36%;border:0;background:transparent;padding:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pm-attention {border-inline-start:3px solid var(--pm-accent)}
      .pm-queue {display:grid;gap:7px;min-width:0}
      .pm-queue + .pm-queue {border-top:1px solid var(--pm-line);padding-top:10px}
      .pm-queue .pm-finding {border:0;padding:0}
      .pm-badge {border-radius:6px;color:var(--pm-accent);background:var(--pm-wash);font-size:12px;padding:1px 7px}
      .pm-task {display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
      .pm-task>button {flex:none;font-size:12px}
      .pm-task>div {min-width:0}
      .pm-task summary {cursor:pointer}
      .pm-task .pm-link {padding-left:0;text-align:left}
      .pm-dashboard .pm-finding summary {line-height:1.7}
      .pm-resume,.pm-recent {row-gap:5px}
      .dpm .pm-resume-row,.pm-project {display:grid;grid-template-columns:minmax(0,1fr) auto;
        text-align:left;align-items:center;gap:4px 10px;padding:7px 3px;border:none}
      .pm-resume article+article,.pm-picks article+article {border-top:1px solid var(--pm-line);padding-top:8px}
      .pm-picks p,.pm-reuse p {line-height:1.65;overflow-wrap:anywhere;margin:6px 0}
      .pm-reuse {display:grid;gap:5px;justify-items:start;padding-bottom:5px}
      .pm-reuse details,.pm-resume article {min-width:0;width:100%;overflow-wrap:anywhere}
      .pm-resume .pm-resume-row {width:100%}
      .pm-project+.pm-project {border-top:1px solid var(--pm-line);border-radius:0}
      .pm-resume-row b,.pm-resume-row .dpm-row small,.pm-project button:first-child {
        overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      .pm-resume-row .dpm-row,.pm-project .dpm-row {grid-column:1/-1;font-size:12px;gap:4px 10px}
      .pm-resume-row .dpm-row {flex-wrap:nowrap}
      .pm-resume-row .dpm-row small {min-width:0}
      .dpm .pm-project button {padding:2px 0;border:0;font-size:12px}
      .dpm .pm-project>button:first-child {font-weight:600;font-size:13px;text-align:left}
      .pm-shortcuts {padding:0 6px}
      .dpm .pm-return {display:none}
      .dpm .dpm-navigation button:focus-visible {outline-offset:-2px}
      @container memory-panel (max-width:720px) {
        .pm-board {display:flex;flex-direction:column;align-items:stretch;gap:12px}
        .pm-stack-col {display:contents}
        .pm-board .pm-notice {order:-4}
        .pm-attention {order:-3}
        .pm-resume {order:-2}
        .pm-highlights {order:-5}
        .pm-ask .dpm-search {flex-wrap:wrap}
        .pm-ask .dpm-search input {flex-basis:100%}
        .pm-picks {order:-1}
        .pm-week .pm-top-project {display:none}
        .dpm .pm-return {display:block;align-self:start;border:none;padding:4px;color:var(--pm-accent)}
        .dpm-grid[data-reading=true]>.dpm-column:first-child,
        .pm-return~.pm-date-filter,.pm-return~.pm-inbox-chart,.pm-return~.dpm-search,.pm-return~.dpm-controls {display:none}
        .dpm-grid[data-reading=true] {grid-template-columns:minmax(0,1fr)}
        .dpm-detail-actions .pm-close-reader {display:none}
        .pm-resume-row:nth-child(n+5) {display:none}
        .pm-dashboard .pm-resume {gap:2px}
      }
      @container memory-panel (max-width:500px) {
        .dpm .dpm-navigation {gap:0;justify-content:space-between}
        .dpm .dpm-navigation {overflow-x:auto}
        .dpm .dpm-navigation button {flex:none;font-size:12px;padding:9px 1px}
        .dpm-navigation small {display:none}
        .dpm-header,.dpm-header .dpm-row {gap:5px}
        .dpm-header button {font-size:12px;padding:6px}
        .dpm-header h1 {font-size:17px}
        .pm-week {font-size:12px;gap:5px;padding:5px 8px}
        .pm-dashboard .pm-block {padding:11px}
        .dpm .pm-resume-row {padding:6px 2px}
        .pm-dashboard .pm-bars small {font-size:10px}
      }
      @media(max-width:800px) {
        .dpm-candidate-grid {grid-template-columns:1fr}
        .dpm-candidate-list {max-height:42vh}
        .dpm-memory-grid {grid-template-columns:1fr}
        .dpm-memory-types {display:flex;flex-wrap:wrap}
        .dpm-memory-types button {gap:6px}
        .dpm-grid {grid-template-columns:1fr;flex:none;min-height:0}
        .dpm-list,.dpm-transcript {max-height:60vh}
        .dpm-column {min-height:160px}
      }
      @media(max-width:460px) {
        .dpm-import-sources {grid-template-columns:1fr}
        .dpm-search input {width:130px}
      }
      .pm-context-search {width:min(100%,720px);margin:clamp(12px,5vh,56px) auto;display:grid;
        grid-template-columns:minmax(0,1fr);gap:12px}
      .pm-context-search h2 {font-size:21px}
      .dpm .pm-context-search input {width:100%;padding:14px 16px;font-size:16px;border-radius:14px}
      .dpm button.pm-context-hit {width:100%;display:grid;text-align:left;gap:7px;padding:12px;
        background:transparent;border:0;border-top:1px solid var(--pm-line);border-radius:0;white-space:normal}
      .pm-history-line {display:grid;gap:10px;grid-template-columns:minmax(0,1fr)}
      .pm-history-line select {max-width:100%}
      .dpm .pm-history-line button.pm-context-hit {border-top:0;border-left:2px solid var(--pm-line);position:relative;padding-left:18px}
      .pm-history-line .pm-context-hit::before {content:"";position:absolute;top:18px;left:-5px;width:8px;height:8px;border-radius:50%;background:var(--pm-accent)}
      .pm-context-search article {min-width:0}
      .pm-context-search summary {cursor:pointer;color:var(--pm-accent);font-size:12px;padding:4px 12px}
      .pm-context-search details .pm-context-hit {padding-inline-start:24px}
      .dpm button.pm-context-hit:focus-visible,.dpm button.pm-context-hit:hover {background:var(--pm-wash)}
      .pm-context-head {display:flex;align-items:baseline;gap:12px;justify-content:space-between;min-width:0}
      .pm-context-head strong {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
      .pm-context-head small {flex:none}
      .pm-context-turn {display:grid;grid-template-columns:30px minmax(0,1fr);gap:6px;line-height:1.65;overflow-wrap:anywhere}
      .pm-board {display:grid;grid-template-columns:minmax(0,1fr);gap:16px;width:min(100%,1040px);margin:10px auto 32px;align-content:start}
      .dpm button.pm-disclosure {display:inline-flex;align-items:center;gap:6px;color:var(--pm-muted);border-color:transparent;padding-inline:5px}
      .pm-warning-count {border-radius:12px;padding:1px 6px;font-size:12px;font-weight:600;background:#fff0d9;color:#8a4804}
      .pm-board-details {display:grid;gap:12px;margin-top:10px;padding:14px;border-radius:12px;background:var(--pm-wash)}
      .pm-metrics {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(122px,100%),1fr));gap:12px}
      .pm-metric {display:grid;gap:4px;font-variant-numeric:tabular-nums}
      .pm-command-bars {margin-top:8px}
      .pm-instructions select,.pm-instructions input {max-width:100%}
      .pm-top-input strong {flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pm-instructions .pm-chart-nav {display:flex;gap:8px}
      .pm-command-bars {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:3px 14px}
      .dpm .pm-command-bars button {display:grid;align-items:center;grid-template-columns:6em 1fr 5em;gap:6px;border-color:transparent;font-size:13px}
      @media (max-width:600px) {
        .pm-command-bars {grid-template-columns:repeat(2,minmax(0,1fr));gap:3px}
        .dpm .pm-command-bars button {grid-template-columns:1fr auto;font-size:12px;gap:3px;padding:5px;text-align:left}
        .pm-command-bars .pm-chart-track {grid-row:2;grid-column:1/-1;height:4px}
      }
      .pm-command-bars .pm-chart-track span {background:#7894d5}
      .pm-command {border-top:1px solid var(--pm-line);padding:12px 0;overflow-wrap:anywhere}
      .pm-command>div:nth-child(2) {white-space:pre-wrap;line-height:1.6;margin:4px 0}
      .pm-command summary {cursor:pointer;color:var(--pm-accent);font-size:12px}
      .pm-board-top h2 {font-size:20px;margin-bottom:4px}
      .pm-progress-line {display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:14px 16px;background:var(--pm-wash);border-radius:12px}
      .pm-progress-line progress {accent-color:var(--pm-accent);flex:1;min-width:80px;max-width:100%;height:9px}
      .pm-board select {max-width:100%;text-overflow:ellipsis}
      .pm-board .dpm-row {min-width:0}
      .pm-session-summary .pm-tag {background:var(--pm-wash);color:var(--pm-accent);padding:1px 6px;border-radius:6px}
      .pm-atlas {--atlas-blue:#7492df;--atlas-ink:color-mix(in srgb,var(--pm-text) 84%,#3656aa);
        display:grid;grid-template-columns:minmax(0,1fr);gap:9px;container-type:inline-size}
      .pm-atlas>small {margin:0}
      .pm-atlas input {max-width:100%}
      .pm-treemap {position:relative;height:176px}
      .dpm .pm-atlas :is(.pm-treemap button,.pm-heat button:not(:nth-child(8n+1)),.pm-links>button) {
        background:color-mix(in srgb,var(--atlas-blue) var(--intensity,25%),var(--pm-paper));color:var(--atlas-ink)}
      .dpm .pm-atlas :is(.pm-treemap,.pm-heat,.pm-links) button:hover:enabled {
        box-shadow:inset 0 0 0 1.5px var(--atlas-blue)}
      .dpm .pm-treemap button {position:absolute;display:flex;justify-content:center;align-items:center;gap:8px;
        border:3px solid var(--pm-paper);border-radius:13px;padding:3px 6px;overflow:hidden;font-weight:500}
      .pm-treemap span,.pm-heat button {overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      .pm-treemap b {font-variant-numeric:tabular-nums;font-size:12px;font-weight:600;padding:2px 6px;
        border-radius:6px;background:color-mix(in srgb,var(--pm-paper) 48%,transparent)}
      .pm-atlas button[aria-pressed=true]:not(.pm-chart-nav button) {outline:2px solid currentColor;outline-offset:-4px}
      .pm-heat {display:grid;grid-template-columns:minmax(0,1.6fr) repeat(7,minmax(0,1fr));gap:4px;text-align:center;align-items:center}
      .dpm .pm-heat button {font-size:12px;padding:6px 1px;border:none;border-radius:5px;font-variant-numeric:tabular-nums}
      .pm-links {position:relative;display:grid;grid-template-columns:36% 22% 42%;align-items:center}
      .pm-links svg {height:100%;color:var(--atlas-blue);opacity:.72;position:absolute;top:0;left:36%;width:22%;pointer-events:none}
      .pm-links>div {grid-column:3;display:grid;gap:4px;min-width:0}
      .pm-links button {overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      @container (max-width:540px) {
        .pm-heat {gap:2px;grid-template-columns:minmax(0,2fr) repeat(7,minmax(0,1fr))}
        .pm-heat small {font-size:9px;letter-spacing:-.4px}
        .pm-treemap {height:218px}
        .dpm .pm-treemap button {flex-direction:column;gap:0;font-size:12px;padding:1px}
        .pm-treemap span {max-width:100%;white-space:normal;overflow-wrap:anywhere;display:-webkit-box;
          -webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:1.15}
        .pm-treemap b {line-height:1.15;background:none;padding:0}
        .dpm .pm-treemap button {border-width:2px;border-radius:10px}
        .pm-atlas .pm-chart-nav {gap:1px}
        .dpm .pm-atlas .pm-chart-nav button {padding:5px}
      }
      .pm-facets {gap:6px}
      .pm-facets strong {margin-right:4px}
      .dpm .pm-facets button {padding:4px 10px;border-radius:16px;overflow-wrap:anywhere;max-width:100%}
      .pm-facets button small {margin-left:6px;font-variant-numeric:tabular-nums}
      .pm-chart {border:1px solid var(--pm-line);border-radius:12px;padding:12px;min-width:0}
      .pm-chart-nav {display:flex;gap:6px;flex-wrap:wrap}
      .dpm .pm-chart-nav button {border:0;padding:6px 10px;color:var(--pm-muted)}
      .dpm .pm-chart-nav button[aria-pressed=true] {color:var(--pm-accent);font-weight:600}
      .pm-chart>small {display:block;margin:8px 7px 4px}
      .dpm .pm-chart-row {display:grid;grid-template-columns:minmax(0,24%) minmax(0,1fr) 125px;
        align-items:center;gap:12px;width:100%;padding:6px 8px;border:0;text-align:left}
      .pm-chart-name,.pm-chart-paths small {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pm-chart-count {display:flex;gap:10px;justify-content:end;align-items:baseline;font-variant-numeric:tabular-nums}
      .pm-chart-track {height:8px;border-radius:6px;background:var(--pm-wash)}
      .pm-chart-track span {display:block;height:100%;border-radius:inherit;background:var(--pm-accent)}
      .pm-chart-paths {display:flex;gap:4px;min-width:0}
      .pm-chart-paths small {padding:1px 6px;border-radius:5px;background:var(--pm-wash);color:var(--pm-text)}
      .pm-chart p,.pm-board-feed>p {color:var(--pm-muted);margin:14px 0}
      .pm-board-feed {overflow-wrap:anywhere}
      .pm-board-tabs button {padding:5px 10px}
      @container memory-panel (max-width:560px) {
        .pm-chart {padding:8px}
        .pm-chart-nav {display:grid;grid-template-columns:repeat(4,1fr);gap:0}
        .dpm .pm-chart-nav button {padding:6px 1px;font-size:12px}
        .dpm .pm-chart-row {grid-template-columns:minmax(0,35%) minmax(0,1fr) auto;gap:8px;padding:7px 5px}
        .pm-chart-count {gap:5px;font-size:12px}
        .pm-chart-row:has(.pm-chart-paths) {grid-template-columns:minmax(0,1fr) auto}
        .pm-chart-paths {grid-row:2;grid-column:1/-1}
      }
      .pm-board-wait {padding:12px 0;border-top:1px solid var(--pm-line)}
      .pm-board-wait>div {display:grid;min-width:0;flex:1}
      .pm-board-wait button.pm-link {overflow:hidden;white-space:nowrap;text-overflow:ellipsis;text-align:left;padding:2px 0}
      .pm-session-summary {overflow-wrap:anywhere;line-height:1.65}
      .pm-session-summary:has([aria-expanded=true]) {background:var(--pm-wash)}
      .pm-session-summary .pm-chevron {margin-left:auto;color:var(--pm-muted)}
      .pm-session-summary .pm-raw-hit {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .pm-session-summary .pm-context-hit {grid-template-columns:minmax(0,1fr)}
      .pm-summary-body {margin:0 12px 14px 18px;padding:4px 16px;border-left:2px solid var(--pm-line)}
      .pm-summary-body section {margin:8px 0 14px}
      .pm-summary-body section>strong {color:var(--pm-accent);font-size:12px}
      .pm-match-hint {display:block;margin-top:3px}
      .pm-memo-line {margin:6px 0}
      .dpm button.pm-memo-detail {display:block;background:none;border:none;padding:2px 0;text-align:left;white-space:normal;line-height:1.65;overflow-wrap:anywhere}
      .dpm button.pm-memo-detail:hover {color:var(--pm-accent)}
      .pm-session .dpm-dialog-head {position:sticky;top:-20px;background:var(--pm-paper);padding:10px 0;z-index:1}
      .pm-session .dpm-message[data-hit=true] {border-left:3px solid var(--pm-accent)}
      .pm-session-summary mark,.pm-context-turn mark {color:inherit;background:color-mix(in srgb,#edbc30 30%,transparent);font-weight:600}
      .pm-task-progress {background:var(--pm-wash);padding:5px 10px;border-radius:8px;flex-wrap:nowrap}
      .pm-task-progress>div {min-width:0;overflow-wrap:anywhere}
      .dpm .pm-task-progress button {flex:none;padding:4px 9px}
      .dpm .pm-settings {z-index:5}
      .pm-settings > div {display:grid;min-width:132px;box-shadow:0 8px 24px #0001}
      .pm-settings > div button {text-align:left}
      .pm-chat {width:min(100%,720px);margin:12px auto;gap:18px;overflow-wrap:anywhere;align-content:start}
      .pm-start {width:min(100%,640px);margin-top:clamp(24px,10vh,116px);gap:24px}
      .pm-intro {text-align:center}
      .pm-intro h2 {font-size:clamp(20px,4cqw,27px);font-weight:600;letter-spacing:-.02em}
      .pm-intro p {color:var(--pm-muted);margin:10px 0 0}
      .pm-compose {display:grid;gap:12px;padding:12px;min-width:0;border:1px solid var(--pm-line);border-radius:18px;
        background:var(--pm-paper);box-shadow:0 4px 16px #00000008}
      .pm-compose:focus-within {border-color:var(--pm-accent)}
      .dpm .pm-compose input {width:100%;font-size:16px;outline:0;padding:6px;border:0;background:none}
      .dpm .pm-compose select {max-width:55%;border:0;background:transparent;font-size:12px;color:var(--pm-muted)}
      .dpm .pm-compose .dpm-primary {padding:7px 19px;border-radius:12px}
      .pm-recent-list {display:grid;gap:2px;margin-top:6px}
      .pm-recent-list>small {padding:6px 8px}
      .dpm :is(.pm-recent-list,.pm-alternatives)>button {display:grid;grid-template-columns:92px minmax(0,1fr) auto;
        align-items:center;gap:10px;text-align:left;border:0;padding:10px 8px;width:100%}
      .pm-chat button span {overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      .dpm .pm-bubble {text-align:left;border:0;white-space:normal;overflow-wrap:anywhere;background:var(--pm-wash);border-radius:16px 16px 4px 16px;padding:10px 16px;max-width:80%;font-size:15px;font-weight:500}
      .pm-found {display:grid;gap:16px;scroll-margin-top:56px;grid-template-columns:minmax(0,1fr)}
      .pm-found h3 {font-weight:600;font-size:17px;margin:6px 0 12px}
      .pm-found article {border-left:2px solid var(--pm-line);padding:0 12px;margin:12px 0}
      .pm-found p {line-height:1.75;white-space:pre-wrap;margin:4px 0;font-size:14px}
      .pm-found summary {color:var(--pm-muted);cursor:pointer;padding:4px 0}
      .pm-link-results {display:grid;gap:5px;margin:12px 0;font-size:16px}
      .pm-link-results a {color:var(--pm-accent)}
      .pm-follow {margin-top:20px;gap:6px}
      .dpm .pm-follow input {font-size:14px}
      .pm-chat .pm-analysis {grid-template-columns:minmax(0,1fr)}
      @container memory-panel (max-width:500px) {
        .pm-start {margin-top:22px}
        .dpm :is(.pm-recent-list,.pm-alternatives)>button {grid-template-columns:76px minmax(0,1fr)}
        .pm-chat :is(.pm-recent-list,.pm-alternatives)>button small {display:none}
        .dpm .pm-bubble {max-width:75%}
      }
    `;

    return {
      inject: ["slots"],
      apply(ctx) {
        const openDsh = id => {
          const workspace = ctx.get("uiWorkspace");
          if (!workspace?.openSession) throw Error("当前 DSH 客户端未提供原会话入口。");
          return workspace.openSession(id);
        };
        ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register({ name: "sidebar.panellist", id: "personal-memory", order: 43, label: () => pluginName },
            () => h("span", { "aria-hidden": true }, "◫")));
        ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: "personal-memory" }, () => h(Panel, { openDsh })));
      },
    };
  },
});

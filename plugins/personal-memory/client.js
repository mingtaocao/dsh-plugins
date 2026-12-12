window.__ModuleLoader__.load({
  id: "dsh-personal-memory",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;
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
        let timer, delay = 50;
        async function load() {
          try {
            const value = await call(op, JSON.parse(key), controller.signal);
            if (controller.signal.aborted) return;
            setRequest({ key, op, value });
            if ((op === "list" && value.scan?.active) || (op === "profile" && (value.scan?.active || value.pending))) {
              timer = setTimeout(load, delay);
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
      const text = ["# 个人记忆"];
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
      if (analysis) return h("section", null,
        h("small", null, "AI 摘要 · ", analysis.model, " · ", analysis.topics.join(" / "),
          analysis.remaining > 0 && " · 未包含 " + analysis.remaining + " 条"),
        h("blockquote", null, analysis.summary),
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
      const result = useRequest("open", { id: citation.sessionId, position: citation.position });
      const rows = result.value?.rows ?? [];
      const index = rows.findIndex(row => row.position === citation.position);
      return h("dialog", { className: "dpm-dialog", ref: dialog, onClose: close, "aria-label": "出处上下文" },
        h("button", { onClick: close }, "返回"),
        h("h2", null, result.value?.title || citation.title || "原文"),
        result.loading ? "读取中…" : index < 0 ? "原消息已不可用" :
          rows.slice(Math.max(0, index - 2), index + 3).map(row =>
            h("section", { key: row.position, className: "dpm-message", "data-hit": row.position === citation.position },
              h("strong", null, row.role === "user" ? "你" : "助手", " #", row.position),
              h("div", { className: "dpm-message-text" }, row.text, row.clipped && "…"))));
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

    function Automation({ settings, update }) {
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
        h("button", { disabled: busy || !settings.cached, onClick: async () => {
          if (!window.confirm("停止自动分析并清空所有 AI 摘要？已确认记忆和原始会话将保留。")) return;
          wait(true);
          try { update(await call("clear-analyses")); choose([]); }
          catch (error) { report(error.message); }
          finally { wait(false); }
        } }, "清空 AI 摘要缓存（" + settings.cached + "）"),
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

    function Memory({ extracting, navigate, seed, clearSeed, version, counts, target, clearTarget, open, changed }) {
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
      const filtered = brief && repeated.length ? repeated : kind === "跨会话" ? patterns :
        items.filter(item => !kind || item.kind === kind);
      const recentRows = sessions.filter(row => row.at >= recent(6));
      const projects = new Set(recentRows.map(row => row.project).filter(Boolean));
      if (brief && !items.length && !failed && !data.error) return null;
      return h("section", { className: "pm-block pm-discoveries" },
        h("div", { className: "dpm-row pm-between" },
          h("h3", null, brief ? repeated.length ? "反复出现的问题 · " + repeated.length : "近期线索" : "智能发现"),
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
            h("summary", null, !(brief && repeated.length) && h("strong", null, item.pattern || item.kind, "　"), item.text.slice(0, brief ? 48 : 90), item.text.length > (brief ? 48 : 90) && "…",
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
      const tasks = request.value.tasks.filter(row => !handled.includes(row));
      const reviews = request.value.reviews.filter(row => !handled.includes(row));
      if (!tasks.length && !reviews.length && !undo && !error) return null;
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

    function Home({ onHandled, overview, browse, navigate, project, insights, showSources }) {
      const info = overview.dashboard;
      const week = info.weekly;
      const [term, setTerm] = useState("");
      const empty = !overview.overall && !overview.scan?.active;
      const label = projectLabels(overview.projects);
      return h("div", { className: "pm-home pm-dashboard" },
        h("form", { className: "dpm-search dpm-row", onSubmit: e => { e.preventDefault(); browse({ query: term.trim() }); } },
          h("input", { type: "search", maxLength: 240, placeholder: "搜项目、讨论或一句原话", "aria-label": "搜索全部会话",
            value: term, onChange: e => setTerm(e.target.value) }),
          h("button", { className: "dpm-primary" }, "搜索会话")),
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
            h("button", { className: "pm-link", onClick: () => navigate("profile") }, "周期总结 →")),
        h("div", { className: "pm-board" },
          h("div", { className: "pm-stack-col" },
            info.pending !== null && h("button", { className: "pm-notice", onClick: () => navigate("extract") },
              info.pending ? info.pending + " 条记忆草稿待审核 →" : "查看上次提炼结果 →"),
            h(Attention, { project, create: insights.create, onHandled }),
            !empty && h(Discoveries, { ...insights, brief: true }),
            !empty && h(Activity, { info, browse })),
          h("div", { className: "pm-stack-col" },
            !empty && h("section", { className: "pm-block pm-resume" },
              h("div", { className: "dpm-row pm-between" }, h("h3", null, "继续上次"),
                h("button", { className: "pm-link", onClick: () => browse() }, "全部会话 →")),
              !overview.rows.length && h("small", null, "正在查找本机会话…"),
              overview.rows.slice(0, 4).map(row => h("button", { key: row.id, className: "pm-resume-row",
                title: row.title, onClick: () => browse({ id: row.id }) },
                h("b", null, row.title), h("small", null, day(row.at)),
                h("span", { className: "dpm-row" }, h(Source, { id: row.source }),
                  row.project && h("small", { title: row.project }, label(row.project)))))),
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
      const [summaryRevision, updateSummaries] = useState(0);
      const [auto, configure] = useState(null);
      const [autoMessage, autoReport] = useState("");
      const settings = useRequest("auto-status", { view });
      useEffect(() => { if (settings.value) configure(settings.value); }, [settings.value]);
      useEffect(() => {
        if (!auto?.sources.length || auto.paused || !["home","discover"].includes(view)) return;
        const controller = new AbortController();
        async function step() {
          if (document.hidden) return;
          try {
            const result = await call("auto-step", {}, controller.signal);
            if (controller.signal.aborted) return;
            if (result.processed) { autoReport("已更新 1 个会话摘要"); updateSummaries(n => n + 1); }
            else if (result.skipped) autoReport(result.skipped + " 个会话无法读取");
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
      const discoveries = useDiscovery("", version, ["home", "discover"].includes(view), summaryRevision);
      const insights = { data: discoveries, navigate: setView, open: openEvidence, browse,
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
        citation && h(Context, { citation, close: () => openEvidence(null) }),
        h("datalist", { id: "dpm-paths" }, overview?.recapProjects?.map(path => h("option", { key: path, value: path }))),
        h("header", { className: "dpm-header dpm-row" },
          h("div", null, h("h1", null, "个人记忆")),
          h("div", { className: "dpm-row" },
            h("button", { className: "dpm-icon", "aria-label": "刷新会话库", title: "重新扫描本机目录并刷新会话库", disabled: busy, onClick: () => action(rescan) }, "↻"),
            h("button", { onClick: () => setImportSource("chatgpt") }, "会话来源"),
            h("button", { "aria-pressed": view === "backup", onClick: () => setView("backup") }, "数据管理"))),
        h("nav", { className: "dpm-navigation dpm-row", "aria-label": "个人记忆视图" },
          [["home", "概览"], ["library", "会话收件箱"], ["recap", "项目空间"], ["memory", "记忆库"], ["discover", "智能发现"]]
            .map(([id, name]) => h("button", { key: id,
              "aria-pressed": view === id || (id === "memory" && view === "extract") || (id === "discover" && view === "profile"),
              onClick: () => setView(id) }, name, id === "library" && overview && h("small", null, overview.overall)))),
        (view === "discover" || view === "profile") && h("div", { className: "dpm-row", role: "group", "aria-label": "洞察视图" },
          h("button", { "aria-pressed": view === "discover", onClick: () => setView("discover") }, "会话线索"),
          h("button", { "aria-pressed": view === "profile", onClick: () => setView("profile") }, "知识画像")),
        overview?.scan?.active && view !== "backup" && h("small", { role: "status" },
          "正在后台扫描本机会话 · 已检查 ", overview.scan.checked, " 个文件，已解析 ", overview.scan.parsed, " 个"),
        overview?.scan?.error && h("small", { role: "alert" }, overview.scan.error),
        view === "backup" && h(React.Fragment, null,
          settings.value ? h(Automation, { settings: auto ?? settings.value, update: configure }) : h("p", null, settings.error || "读取设置…"),
          h(Storage, { refresh }), h(Backup, { restored })),
        auto?.sources.length > 0 && view !== "backup" && h("small", { role: "status" },
          auto.paused ? "自动分析已暂停，请在数据管理中重新授权。" : "自动分析已开启 · " + (autoMessage || auto.model)),
        view === "discover" && h(Discoveries, insights),
        view === "profile" && h(Profile, { version, open: openEvidence,
          project: path => { setRecapProject(path); setView("recap"); } }),
        view === "home" && (overview ? h(Home, { onHandled, overview, insights, browse, navigate: setView, showSources: () => setImportSource("chatgpt"),
          project: path => { setRecapProject(path); setView("recap"); } }) : h("p", null, library.error || "正在汇总会话…")),
        h("div", { hidden: view !== "memory" && view !== "extract" },
          h(Memory, { extracting: view === "extract", navigate: setView, seed, clearSeed: () => setSeed(null), version: version + ":" + review, counts: overview?.counts ?? {}, target: memoryTarget,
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
                  h("strong", null, h(Highlight, { text: row.title, query: submitted }), savedIds.has(row.id) && h("span", { className: "dpm-star", title: "已收藏" }, " ★"),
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
      .pm-resume-row+.pm-resume-row,.pm-project+.pm-project {border-top:1px solid var(--pm-line);border-radius:0}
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
        .pm-discoveries {order:-1}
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
          ctx.slots.register({ name: "sidebar.panellist", id: "personal-memory", order: 43, label: () => "个人记忆" },
            () => h("span", { "aria-hidden": true }, "◫")));
        ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: "personal-memory" }, () => h(Panel, { openDsh })));
      },
    };
  },
});

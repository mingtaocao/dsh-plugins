window.__ModuleLoader__.load({
  id: "dsh-personal-memory",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;
    const sources = {
      dsh: { name: "DSH", color: "#5379d9" },
      chatgpt: { name: "ChatGPT", color: "#168365" },
      claude: { name: "Claude", color: "#b75d3d" },
      "claude-code": { name: "Claude Code", color: "#835fc5" },
    };
    const projectName = path => path.split(/[\\/]/u).filter(Boolean).at(-1) || path;
    const day = value => value?.slice(0, 10) || "日期未知";
    const recent = days => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const externalId = row => row.id.slice(row.source.length + 1);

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

    function useRequest(op, args) {
      const key = args ? JSON.stringify(args) : "";
      const [request, setRequest] = useState({});
      useEffect(() => {
        if (!key) return;
        const controller = new AbortController();
        call(op, JSON.parse(key), controller.signal).then(value => {
          if (!controller.signal.aborted) setRequest({ key, op, value });
        }).catch(error => {
          if (!controller.signal.aborted) setRequest({ key, op, error: error.message });
        });
        return () => controller.abort();
      }, [op, key]);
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

    function ImportDialog({ initialSource, counts, includeImports, close, changed, imported }) {
      const dialog = useRef(null);
      const [source, setSource] = useState(initialSource);
      const [project, setProject] = useState("");
      const [files, setFiles] = useState([]);
      const [preview, setPreview] = useState(null);
      const [problem, setProblem] = useState("");
      const [busy, setBusy] = useState(false);
      const [permission, setPermission] = useState(!!includeImports);
      useEffect(() => { dialog.current.showModal(); }, []);
      useEffect(() => { setPermission(!!includeImports); }, [includeImports]);

      function choose(next) {
        setFiles(next);
        setPreview(null);
        setProblem("");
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
        h("div", { className: "dpm-import-sources" }, Object.keys(sources).filter(id => id !== "dsh").map(id =>
          h("button", { key: id, type: "button", "aria-pressed": source === id, disabled: busy,
            onClick: () => { setSource(id); choose([]); } }, h(Source, { id }), h("small", null, counts[id] || 0, " 个会话")))),
        h("p", null, source === "claude-code"
          ? "选择本机 Claude Code 的会话 JSONL，可一次选择多个。文件通常在 ~/.claude/projects 下。"
          : "直接选择官方导出 ZIP，或选择解压后的 conversations.json 和编号分卷。"),
        source === "chatgpt" && h("a", { href: "https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data",
          target: "_blank", rel: "noreferrer" }, "在 ChatGPT 中导出数据"),
        h("form", { onSubmit: event => { event.preventDefault(); if (files.length) upload(false); } },
          h("label", { className: "dpm-file", key: source, onDragOver: e => e.preventDefault(),
            onDrop: e => { e.preventDefault(); if (!busy) choose(Array.from(e.dataTransfer.files)); } },
            h("strong", null, files.length ? "已选 " + files.length + " 个文件" : "选择或拖入会话文件"),
            h("input", { type: "file", accept: source === "claude-code" ? ".jsonl" : ".zip,.json", multiple: true,
              "aria-label": "会话文件", disabled: busy, onChange: e => choose(Array.from(e.target.files)) }),
            h("small", null, files.length ? files.slice(0, 3).map(file => file.name).join("、") : "每批最多 48 MiB")),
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
          h("span", null, "允许 DSH 对话检索导入的会话", h("small", null, "开启后，相关原文片段可随检索结果交给当前模型。"))));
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
      return h("details", { className: "dpm-evidence" },
        h("summary", null, refs.length === 1 ? "查看出处" : "查看 " + refs.length + " 条出处"),
        refs.map(ref => h("div", { className: "dpm-citation", key: ref.sessionId + ":" + ref.position },
          h("button", { onClick: () => open(ref) }, ref.title, " · #", ref.position, " ↗"),
          h("small", null, day(ref.at)), h("blockquote", null, ref.excerpt))));
    }

    function Draft({ draft, cards, open, busy, action }) {
      const [items, setItems] = useState(() => draft.proposals.map(row => ({ ...row, accepted: !row.replace })));
      const edit = (id, patch) => setItems(current => current.map(row => row.id === id ? { ...row, ...patch } : row));
      const chosen = items.filter(row => row.accepted);
      return h("section", { className: "dpm-draft", "aria-label": "回顾草稿" },
        h("div", { className: "dpm-recap-top dpm-row" },
          h("div", null, h("h2", null, "核对回顾草稿"),
            h("small", null, draft.model, " · 检查了 ", draft.scanned, " 条消息",
              draft.remaining > 0 && " · 还有 " + draft.remaining + " 条可在下一批处理",
              draft.unreadable > 0 && " · " + draft.unreadable + " 个会话读取失败")),
          h("button", { disabled: busy, onClick: () => action("recap-discard", { id: draft.id }) }, "丢弃草稿")),
        !items.length && h("p", null, "这批会话没有可补充的决定、进展或待跟进事项。"),
        items.map(row => {
          const previous = cards.find(card => card.id === row.replace);
          return h("article", { className: "dpm-draft-item", key: row.id },
            h("label", { className: "dpm-row dpm-draft-check" },
              h("input", { type: "checkbox", checked: row.accepted, disabled: busy, onChange: e => edit(row.id, { accepted: e.target.checked }) }),
              h("strong", null, (previous ? "更新 · " : "") + categories[row.category].label)),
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
          chosen.length < items.length && h("small", null, "未选中的条目不会保存，本批消息仍会记为已处理。"),
          h("button", { className: "dpm-primary", disabled: busy || chosen.some(row => !row.title.trim() || !row.detail.trim()),
            onClick: () => action("recap-save", { review: { id: draft.id,
              items: chosen.map(({ id, title, detail }) => ({ id, title, detail })) } }) },
            chosen.length ? "保存 " + chosen.length + " 条回顾" : "标记这批已处理")));
    }

    function Recap({ project, projects, chooseProject, open }) {
      const pending = useRequest("recap-get", project && { project });
      const [override, setOverride] = useState(null);
      const [includeExternal, setIncludeExternal] = useState(false);
      const [running, setRunning] = useState("");
      const [feedback, setFeedback] = useState(null);
      const request = useRef(null);
      useEffect(() => () => request.current?.abort(), []);
      const recap = override?.project === project ? override.data : pending.value;
      async function act(op, input) {
        const controller = new AbortController();
        request.current = controller;
        setRunning(op);
        setFeedback(null);
        try {
          const result = await call(op, { project, ...input }, controller.signal);
          setOverride({ project, data: { model: recap.model, ...result } });
          if (result.noChanges) setFeedback({ text: result.unreadable
            ? "已读会话没有新内容，另有 " + result.unreadable + " 个会话读取失败。" : "没有新增或变更的消息。" });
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
            projects.map(path => h("option", { key: path, value: path, title: path }, projectName(path))))),
        !projects.length && h("div", { className: "dpm-empty" }, "有项目会话后，就可以提炼回顾。导入时可填写项目标签。"),
        pending.error && h("p", { className: "dpm-error", role: "alert" }, pending.error),
        feedback && h("p", { className: feedback.error ? "dpm-error" : "dpm-status",
          role: feedback.error ? "alert" : "status" }, feedback.text),
        recap && !recap.draft && h("div", { className: "dpm-generate dpm-row" },
          h("div", null,
            h("label", { className: "dpm-row" }, h("input", { type: "checkbox", checked: includeExternal, disabled: !!running,
              onChange: e => setIncludeExternal(e.target.checked) }), "纳入同项目的导入会话"),
            h("small", null, recap.model ? "选定的原文会送给 DSH 默认模型 " + recap.model : "先在 DSH 设置中选择默认模型"),
            includeExternal && h("small", null, "导入会话需要设置相同项目标签。")),
          h("button", { className: "dpm-primary", disabled: !!running || !recap.model,
            onClick: () => act("recap-generate", { includeExternal }) },
            running === "recap-generate" ? "正在提炼…" : recap.updatedAt ? "提炼新增内容" : "生成回顾"),
          running === "recap-generate" && h("button", { onClick: () => request.current?.abort() }, "取消")),
        recap?.draft && h(Draft, { key: recap.draft.id, draft: recap.draft, cards: recap.cards, open, busy: !!running, action: act }),
        recap && h("div", { className: "dpm-recap-columns" }, Object.entries(categories).map(([id, category]) => {
          const cards = recap.cards.filter(card => card.category === id);
          return h("section", { className: "dpm-recap-section", "data-category": id, key: id },
            h("header", { className: "dpm-category-head dpm-row" },
              h("h3", null, category.label), h("small", null, cards.length)),
            !cards.length && h("p", { className: "dpm-empty-line" }, category.empty),
            cards.map(card => h("article", { className: "dpm-recap-card", key: card.id },
              h("h4", null, card.title), h("p", null, card.detail),
              card.at && h("time", { className: "dpm-card-date", dateTime: card.at }, day(card.at)),
              h(Evidence, { refs: card.evidence, open }),
              !recap.draft && h("button", { className: "dpm-remove-card", disabled: !!running, onClick: () => {
                if (window.confirm("移除这条已保存的回顾？")) act("recap-remove", { id: card.id });
              } }, "移除"))));
        })));
    }

    function Panel({ openDsh }) {
      const [view, setView] = useState("recap");
      const [recapProject, setRecapProject] = useState("");
      const [assignProject, setAssignProject] = useState(null);
      const [source, setSource] = useState("");
      const [project, setProject] = useState("");
      const [since, setSince] = useState("");
      const [onDay, setOnDay] = useState("");
      const [saved, setSaved] = useState(false);
      const [query, setQuery] = useState("");
      const [submitted, setSubmitted] = useState("");
      const [offset, setOffset] = useState(0);
      const [selection, setSelection] = useState(null);
      const [version, setVersion] = useState(0);
      const [importSource, setImportSource] = useState("");
      const [note, setNote] = useState(null);
      const [status, setStatus] = useState("");
      const [error, setError] = useState("");
      const [busy, setBusy] = useState(false);
      const reader = useRef(null);
      const hit = useRef(null);
      const list = useRef(null);
      const filters = { source, project, since, day: onDay, saved, offset, version };
      const baseView = !source && !project && !since && !onDay && !saved && !offset;
      const listing = useRequest("list", view === "library" && !submitted && !baseView && filters);
      const library = useRequest("list", { version });
      const searching = useRequest("search", view === "library" && submitted && { ...filters, query: submitted });
      const active = submitted ? searching : baseView ? library : listing;
      const overview = library.value;
      const rows = active.value?.groups ?? active.value?.rows ?? [];
      const selected = selection ?? (rows[0] && { id: rows[0].id, position: rows[0].hits?.[0]?.position });
      const reading = useRequest("open", view === "library" && selected && { ...selected, version });
      const detail = reading.value;
      const refresh = () => setVersion(n => n + 1);

      useEffect(() => {
        if (detail && reader.current) {
          reader.current.scrollTop = 0;
          hit.current?.scrollIntoView({ block: "nearest" });
        }
      }, [detail]);
      useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [source, project, since, onDay, saved, submitted, offset]);

      useEffect(() => { setAssignProject(null); }, [detail?.id]);
      function resetSelection() { setOffset(0); setSelection(null); setNote(null); }
      function openEvidence(ref) {
        setView("library"); setSubmitted(""); setQuery(""); setSource(""); setProject("");
        setSince(""); setOnDay(""); setSaved(false); setOffset(0); setNote(null);
        setSelection({ id: ref.sessionId, position: ref.position });
      }
      function filter(set, value) { set(value); resetSelection(); }
      function select(row, position) {
        setSelection({ id: row.id, position }); setNote(null);
        if (matchMedia("(max-width: 800px)").matches) requestAnimationFrame(() => reader.current?.scrollIntoView({ block: "start" }));
      }
      async function action(run) {
        setBusy(true); setError(""); setStatus("");
        try { await run(); }
        catch (problem) { setError(problem.message); }
        finally { setBusy(false); }
      }
      const currentSource = sources[source]?.name;
      const count = active.value?.total;
      const savedIds = overview?.saved ?? [];
      const moment = value => since === value ? "" : value;
      const activity = Array.from({ length: 14 }, (_, i) => recent(13 - i));
      const activityMax = Math.max(1, ...Object.values(overview?.activity ?? {}));
      const sourceLink = detail && /^[a-z0-9-]{1,100}$/i.test(externalId(detail)) &&
        (detail.source === "chatgpt" ? "https://chatgpt.com/c/" + externalId(detail) :
          detail.source === "claude" ? "https://claude.ai/chat/" + externalId(detail) : null);

      return h("section", { className: "dpm" },
        h("style", null, css),
        h("header", { className: "dpm-header dpm-row" },
          h("div", null, h("h1", null, "个人记忆")),
          h("div", { className: "dpm-row" },
            h("button", { className: "dpm-icon", "aria-label": "刷新会话库", title: "刷新会话库", onClick: refresh }, "↻"),
            h("button", { onClick: () => setImportSource("chatgpt") }, "会话来源"),
            view === "library" && h("button", { className: "dpm-primary", onClick: () => setImportSource(source && source !== "dsh" ? source : "chatgpt") }, "导入会话"))),
        h("nav", { className: "dpm-navigation dpm-row", "aria-label": "个人记忆视图" },
          h("button", { "aria-pressed": view === "recap", onClick: () => setView("recap") }, "项目回顾"),
          h("button", { "aria-pressed": view === "library", onClick: () => setView("library") }, "会话库",
            overview && h("small", null, overview.overall))),
        h("div", { className: "dpm-recap-view", hidden: view !== "recap" },
          overview && h(Recap, { project: recapProject || overview.defaultProject || "",
            projects: overview.recapProjects ?? [], chooseProject: setRecapProject, open: openEvidence }),
          !overview && h("p", { className: "dpm-empty-line", role: library.error ? "alert" : "status" }, library.error || "正在读取项目…")),
        view === "library" && h(React.Fragment, null,
        h("form", { className: "dpm-search dpm-row", onSubmit: event => {
          event.preventDefault(); filter(setSubmitted, query.trim());
        } },
          h("input", { type: "search", value: query, maxLength: 240, "aria-label": "搜索会话",
            placeholder: "搜标题、项目或一句原话", onChange: e => {
              setQuery(e.target.value); if (!e.target.value) filter(setSubmitted, "");
            } }),
          h("button", { className: "dpm-primary", disabled: !query.trim() }, active.loading && submitted ? "检索中…" : "搜索")),
        overview && Object.keys(overview.activity ?? {}).length > 0 && h("div", { className: "dpm-activity dpm-row" },
          h("div", null, h("strong", null, "近 14 天"), h("small", null, onDay ? onDay + " 的会话" : "按会话创建日期")),
          h("div", { className: "dpm-bars", role: "group", "aria-label": "按日期查看会话" }, activity.map(date => {
            const n = overview.activity[date] ?? 0;
            const label = date + " · " + n + " 个会话";
            return h("button", { key: date, title: label, "aria-label": label, "aria-pressed": onDay === date,
              onClick: () => { setSince(""); filter(setOnDay, onDay === date ? "" : date); } },
              h("span", { style: { height: (n ? 20 + n / activityMax * 80 : 12) + "%" }, "data-active": n > 0 }));
          }))),
        h("div", { className: "dpm-controls" },
          h("nav", { className: "dpm-row dpm-tabs", "aria-label": "会话来源筛选" },
            h("button", { "aria-pressed": !source && !saved, onClick: () => { filter(setSource, ""); setSaved(false); } },
              "全部", h("small", null, overview?.overall ?? "")),
            ...Object.keys(sources).map(id => h("button", { key: id, "aria-pressed": source === id && !saved,
              onClick: () => { filter(setSource, id); setSaved(false); } },
              h(Source, { id }), h("small", null, overview?.counts[id] ?? 0))),
            h("button", { "aria-pressed": saved, onClick: () => { filter(setSaved, !saved); setSource(""); } },
              "★ 收藏", h("small", null, savedIds.length))),
          h("div", { className: "dpm-row dpm-filters" },
            h("select", { value: project, "aria-label": "项目或工作区", onChange: e => filter(setProject, e.target.value) },
              h("option", { value: "" }, "全部项目"),
              (overview?.projects ?? []).map(path => h("option", { key: path, value: path, title: path }, projectName(path)))),
            h("button", { "aria-pressed": !!since && since === recent(6), onClick: () => { setOnDay(""); filter(setSince, moment(recent(6))); } }, "近 7 天"),
            h("button", { "aria-pressed": !!since && since === recent(29), onClick: () => { setOnDay(""); filter(setSince, moment(recent(29))); } }, "近 30 天"),
            (since || project || onDay) && h("button", { onClick: () => { setSince(""); setOnDay(""); filter(setProject, ""); } }, "清除筛选"))),
        (error || active.error || library.error) && h("p", { className: "dpm-error", role: "alert" }, error || active.error || library.error),
        status && h("p", { className: "dpm-status", role: "status" }, status),
        overview && !overview.dshAvailable && h("p", { className: "dpm-error" }, "当前配置未提供 DSH 会话查询服务。"),
        h("div", { className: "dpm-grid" },
          h("section", { className: "dpm-column", "aria-label": "会话列表" },
            h("div", { className: "dpm-column-head" },
              h("h2", null, submitted ? "搜索结果" : saved ? "收藏的会话" : currentSource || "最近会话"),
              h("small", { role: "status" }, active.loading ? "正在读取…" : count == null ? "" : count + " 个会话"),
              submitted && active.value && h("div", { className: "dpm-search-meta" },
                "已检索 ", active.value.dshScanned + active.value.importsScanned, " 个会话",
                active.value.dshSkipped ? " · " + active.value.dshSkipped + " 个读取失败" : "")),
            h("div", { className: "dpm-list", ref: list }, rows.map(row =>
              h("article", { className: "dpm-list-item", key: row.id, "data-selected": selected?.id === row.id },
                h("button", { className: "dpm-session", onClick: () => select(row, row.hits?.[0]?.position),
                  "aria-pressed": selected?.id === row.id },
                  h("strong", null, h(Highlight, { text: row.title, query: submitted }), savedIds.includes(row.id) && h("span", { className: "dpm-star", title: "已收藏" }, " ★")),
                  h("span", { className: "dpm-row dpm-meta" }, h(Source, { id: row.source }),
                    h("time", null, day(row.at)), row.project && h("span", { title: row.project }, projectName(row.project)))),
                submitted && h("div", { className: "dpm-hits" }, row.hits.map(match =>
                  h("button", { key: match.position, onClick: () => select(row, match.position),
                    "aria-pressed": selected?.id === row.id && selected?.position === match.position },
                    h("span", null, match.role === "user" ? "提问" : "回复"),
                    h("span", null, h(Highlight, { text: match.text, query: submitted }))))))),
              !rows.length && !active.loading && !active.error && h("div", { className: "dpm-empty" },
                h("strong", null, submitted ? "没有找到相关会话" : saved ? "还没有收藏" : "这里还没有会话"),
                h("p", null, submitted ? "试试更短的关键词，或清除当前筛选。" :
                  saved ? "在会话详情里点收藏，就能在这里找到它。" :
                    source && source !== "dsh" ? "导入导出包后，正文会出现在搜索中。" : "调整筛选条件，或导入其他来源的会话。"),
                !submitted && !saved && source !== "dsh" && h("button", { onClick: () => setImportSource(source || "chatgpt") }, "导入会话"))),
            h(Pager, { offset, total: count ?? 0, move: next => { setSelection(null); setNote(null); setOffset(next); } })),
          h("section", { className: "dpm-column dpm-reader", "aria-label": "会话详情" },
            detail ? h(React.Fragment, null,
              h("div", { className: "dpm-column-head dpm-detail-head" },
                h("h2", null, detail.title),
                h("div", { className: "dpm-row dpm-meta" }, h(Source, { id: detail.source }), h("time", null, day(detail.at)),
                  detail.project && h("span", { title: detail.project }, projectName(detail.project)), h("span", null, detail.messages, " 条消息")),
                h("div", { className: "dpm-row dpm-detail-actions" },
                  detail.source === "dsh" && h("button", { className: "dpm-primary", onClick: () => action(() => openDsh(externalId(detail))) }, "打开原会话 ↗"),
                  sourceLink && h("a", { className: "dpm-button", href: sourceLink, target: "_blank", rel: "noreferrer" }, "打开原会话 ↗"),
                  h("button", { disabled: busy, "aria-pressed": !!detail.saved,
                    onClick: () => action(async () => {
                      await call("save", { id: detail.id, note: detail.saved ? null : "" }); setNote(null); refresh();
                    }) }, detail.saved ? "★ 已收藏" : "☆ 收藏"),
                  detail.saved && h("button", { onClick: () => setNote(detail.saved.note) }, detail.saved.note ? "编辑笔记" : "添加笔记"),
                  detail.source !== "dsh" && h("button", { disabled: busy, onClick: () => setAssignProject(detail.project) }, "设置项目"),
                  detail.source !== "dsh" && h("button", { disabled: busy, className: "dpm-quiet", onClick: () => {
                    if (window.confirm("从个人记忆移除这份导入会话？")) action(async () => {
                      await call("remove", { id: detail.id }); resetSelection(); refresh();
                    });
                  } }, "移除导入记录"))),
              h("div", { className: "dpm-transcript", ref: reader },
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
                note !== null ? h("form", { className: "dpm-note", onSubmit: event => {
                  event.preventDefault();
                  action(async () => { await call("save", { id: detail.id, note }); setNote(null); refresh(); });
                } },
                  h("label", null, "收藏笔记", h("textarea", { value: note, maxLength: 2000, onChange: e => setNote(e.target.value) })),
                  h("div", { className: "dpm-row" }, h("button", { className: "dpm-primary", disabled: busy }, "保存笔记"),
                    h("button", { type: "button", onClick: () => setNote(null) }, "取消"))) :
                  detail.saved?.note && h("aside", { className: "dpm-note" }, h("strong", null, "收藏笔记"), h("p", null, detail.saved.note)),
                detail.rows.map(message => h("section", { className: "dpm-message", key: message.position,
                  ref: selected?.position === message.position ? hit : null, "data-hit": selected?.position === message.position },
                  h("div", { className: "dpm-row dpm-message-head" },
                    h("strong", null, message.role === "user" ? "你" : "助手"),
                    h("small", null, "#", message.position),
                    h("button", { onClick: () => action(async () => {
                      await navigator.clipboard.writeText(message.text); setStatus("已复制消息 #" + message.position);
                    }) }, "复制")),
                  h("div", { className: "dpm-message-text" }, h(Highlight, { text: message.text, query: submitted })),
                  message.clipped && h("small", null, "长消息仅预览前 32,000 字。")))),
              h(Pager, { offset: detail.offset, total: detail.messages,
                move: next => setSelection({ id: detail.id, offset: next }) })) :
              h("div", { className: "dpm-empty" }, reading.error || (reading.loading ? "正在打开会话…" : "选择一个会话查看原文。"))))),
        importSource && h(ImportDialog, { initialSource: importSource, counts: overview?.counts ?? {},
          includeImports: overview?.includeImports, close: () => setImportSource(""), changed: refresh,
          imported: (id, info) => {
            setImportSource(""); setStatus(importSummary(info));
            setSaved(false); setProject(""); setSince(""); setOnDay(""); setQuery(""); setSubmitted(""); filter(setSource, id); refresh();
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
      .dpm-recap-columns {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
      .dpm-recap-section {--pm-category:#5379d9;min-width:0;min-height:115px;overflow:hidden;
        border:1px solid var(--pm-line);background:var(--pm-paper);border-radius:10px}
      .dpm-recap-section[data-category=progress] {--pm-category:#2b8a69}
      .dpm-recap-section[data-category=followup] {--pm-category:#b2772b}
      .dpm-category-head {gap:7px;padding:9px 12px;border-bottom:1px solid var(--pm-line);
        background:color-mix(in srgb,var(--pm-category) 6%,var(--pm-paper))}
      .dpm-category-head::before {content:"";width:7px;height:7px;border-radius:50%;background:var(--pm-category)}
      .dpm-category-head small {margin-inline-start:auto;font-variant-numeric:tabular-nums}
      .dpm-recap-section h3,.dpm-recap-card h4 {margin:0;font-size:13px;font-weight:650}
      .dpm-recap-section > .dpm-empty-line {padding:0 12px}
      .dpm-recap-card {padding:12px;overflow-wrap:anywhere}
      .dpm-recap-card + .dpm-recap-card {border-top:1px solid var(--pm-line)}
      .dpm-recap-card p {margin:4px 0 6px;white-space:pre-wrap}
      .dpm-card-date {color:var(--pm-muted);font-size:11px}
      .dpm-empty-line {color:var(--pm-muted);margin:8px 0}
      .dpm-evidence {font-size:12px}
      .dpm-evidence summary {cursor:pointer;color:var(--pm-muted);padding-block:3px}
      .dpm-citation {padding:7px 0}
      .dpm-citation small {display:block;margin:4px 0}
      .dpm-citation blockquote {margin:4px 0;padding-left:8px;border-left:2px solid var(--pm-line);
        color:var(--pm-muted);white-space:pre-wrap;overflow-wrap:anywhere;max-height:124px;overflow:auto}
      .dpm .dpm-remove-card {padding:3px 0;background:none;border:0;color:var(--pm-muted);font-size:11px}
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
      .dpm-activity {padding:9px 12px;border:1px solid var(--pm-line);border-radius:12px;background:var(--pm-paper);gap:14px}
      .dpm-activity strong,.dpm-activity small {display:block;font-size:12px}
      .dpm-activity small {margin-top:2px}
      .dpm-bars {display:grid;grid-template-columns:repeat(14,minmax(0,1fr));flex:1;min-width:160px;max-width:600px;gap:3px}
      .dpm-bars button {height:32px;display:grid;align-items:end;justify-items:center;padding:2px;border-color:transparent;border-radius:5px}
      .dpm-bars span {width:100%;max-width:15px;background:var(--pm-line);border-radius:3px}
      .dpm-bars span[data-active=true] {background:var(--pm-accent)}
      .dpm-controls {display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
      .dpm-tabs button,.dpm-filters button {display:flex;align-items:center;gap:6px;font-size:12px}
      .dpm-tabs button small {font-variant-numeric:tabular-nums}
      .dpm-filters select {font-size:12px;max-width:190px}
      .dpm-source {display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
      .dpm-dot {width:7px;height:7px;border-radius:50%;display:inline-block;flex:none}
      .dpm-grid {display:grid;grid-template-columns:minmax(240px, 1fr) minmax(0, 1.75fr);flex:1;min-height:360px;gap:12px}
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
      .dpm-import-sources {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin:14px 0}
      .dpm-import-sources button {display:grid;justify-items:start;gap:5px;font-size:13px}
      .dpm-file {border:1px dashed var(--pm-line);background:var(--pm-wash);padding:15px;margin:12px 0;
        display:grid;gap:8px;border-radius:10px;cursor:pointer}
      .dpm-file input {width:100%;font-size:12px}
      .dpm-import-actions input {flex:1}
      .dpm-import-preview {border:1px solid var(--pm-line);border-radius:9px;padding:12px;margin-top:12px;overflow-wrap:anywhere}
      .dpm-import-preview ul {font-size:13px}
      .dpm-privacy {border-top:1px solid var(--pm-line);margin-top:15px;padding-top:12px;display:flex;align-items:flex-start;gap:8px;font-size:13px}
      .dpm-privacy small {display:block;margin-top:4px}
      @media(max-width:800px) {
        .dpm-recap-columns {grid-template-columns:1fr}
        .dpm-recap-section {min-height:auto}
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

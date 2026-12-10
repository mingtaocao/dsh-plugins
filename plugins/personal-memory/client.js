window.__ModuleLoader__.load({
  id: "dsh-personal-memory",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const labels = { dsh: "DSH", chatgpt: "ChatGPT", claude: "Claude", "claude-code": "Claude Code" };

    async function call(op, args = {}) {
      const response = await fetch(new URL("api/dsh-personal-memory", document.baseURI), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, ...args }),
      });
      if (!response.ok) throw Error("DSH 请求失败 (" + response.status + ")");
      const reply = await response.json();
      if (!reply.ok) throw Error(reply.error);
      return reply.value;
    }

    function Pager({ offset, total, move }) {
      if (total <= 30) return null;
      return h("nav", { className: "dpm-row", "aria-label": "分页" },
        h("button", { disabled: offset === 0, onClick: () => move(offset - 30) }, "上一页"),
        h("span", null, (offset + 1) + "–" + Math.min(offset + 30, total) + " / " + total),
        h("button", { disabled: offset + 30 >= total, onClick: () => move(offset + 30) }, "下一页"));
    }

    function Panel() {
      const [data, setData] = React.useState(null);
      const [source, setSource] = React.useState("");
      const [project, setProject] = React.useState("");
      const [query, setQuery] = React.useState("");
      const [result, setResult] = React.useState(null);
      const [selection, setSelection] = React.useState(null);
      const [detail, setDetail] = React.useState(null);
      const [offset, setOffset] = React.useState(0);
      const [version, setVersion] = React.useState(0);
      const [notice, setNotice] = React.useState("");
      const [error, setError] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      const [importSource, setImportSource] = React.useState("chatgpt");
      const [importProject, setImportProject] = React.useState("");
      const [file, setFile] = React.useState(null);
      const [preview, setPreview] = React.useState(null);
      const focused = React.useRef(null);
      const refresh = () => setVersion(value => value + 1);
      React.useEffect(() => {
        let active = true;
        call("list", { source, project, offset }).then(value => {
          if (active) setData(value);
        }).catch(e => { if (active) setError(e.message); });
        return () => { active = false; };
      }, [source, project, offset, version]);
      React.useEffect(() => {
        setDetail(null);
        if (!selection) return;
        let active = true;
        call("open", selection).then(value => {
          if (active) setDetail(value);
        }).catch(e => { if (active) setError(e.message); });
        return () => { active = false; };
      }, [selection, version]);
      React.useEffect(() => {
        if (detail && focused.current) focused.current.scrollIntoView({ block: "nearest" });
      }, [detail]);

      async function action(run) {
        setError("");
        setNotice("");
        setBusy(true);
        try { await run(); }
        catch (e) { setError(e.message); }
        finally { setBusy(false); }
      }
      function changeFilter(set, value) {
        set(value);
        setOffset(0);
        setResult(null);
        setSelection(null);
      }
      const pick = row => setSelection({ id: row.id, position: row.position });
      const rows = result?.hits ?? data?.rows ?? [];
      const fileTypes = importSource === "claude-code" ? ".jsonl" : ".json";
      const importSummary = record => "新增 " + record.added + " · 更新 " + record.updated +
        " · 重复 " + record.same + " · 跳过 " + record.skipped;
      return h("section", { className: "dpm" },
        h("style", null, css),
        h("header", { className: "dpm-row" },
          h("h1", null, "个人记忆"),
          h("button", { onClick: () => { refresh(); setResult(null); } }, "刷新")),
        error && h("p", { role: "alert" }, error),
        notice && h("p", { role: "status" }, notice),
        h("div", { className: "dpm-row dpm-counts" }, Object.entries(labels).map(([id, name]) =>
          h("button", { key: id, "aria-pressed": source === id, onClick: () => changeFilter(setSource, source === id ? "" : id) },
            name, " ", data?.counts[id] ?? "—"))),
        data && !data.dshAvailable && h("p", null, "当前配置未提供 DSH 会话查询服务。"),
        h("details", { className: "dpm-sources" },
          h("summary", null, "导入会话与访问设置"),
          h("form", { className: "dpm-row", onSubmit: event => {
            event.preventDefault();
            action(async () => {
              if (file.size > 16 * 1024 * 1024) throw Error("单个文件不能超过 16 MiB。");
              const args = { source: importSource, project: importProject, raw: await file.text() };
              const info = await call("preview", args);
              setPreview({ args, info });
            });
          } },
            h("select", { value: importSource, disabled: busy, "aria-label": "导入来源", onChange: e => {
              setImportSource(e.target.value); setFile(null); setPreview(null);
            } }, Object.entries(labels).filter(([id]) => id !== "dsh").map(([id, name]) => h("option", { key: id, value: id }, name))),
            h("input", { "aria-label": "归入项目", disabled: busy, placeholder: "项目标签（选填）", value: importProject, onChange: e => { setImportProject(e.target.value); setPreview(null); } }),
            h("input", { key: importSource, type: "file", accept: fileTypes, disabled: busy, "aria-label": "会话文件", onChange: e => { setFile(e.target.files[0]); setPreview(null); } }),
            h("button", { disabled: busy || !file }, "预览导入")),
          h("p", null, importSource === "claude-code" ? "选择本机 Claude Code 的会话 JSONL。" :
            "先解压官方导出包，再选择包含会话的 JSON 文件。"),
          preview && h("div", null,
            h("p", null, importSummary(preview.info)),
            h("ul", null, preview.info.examples.map(item => h("li", { key: item.id }, item.title, " · ", item.messages, " 条消息"))),
            h("button", { disabled: busy, onClick: () => action(async () => {
              const imported = await call("import", preview.args);
              setNotice(importSummary(imported));
              setPreview(null); setResult(null); setOffset(0); refresh();
            }) }, "确认导入")),
          data && h("label", { className: "dpm-row" },
            h("input", { type: "checkbox", checked: data.includeImports, disabled: busy,
              onChange: e => { const enabled = e.target.checked; action(async () => {
                await call("permission", { enabled }); refresh();
              }); } }), "允许普通 DSH 会话检索导入记录（匹配片段会交给当前模型）")),
        h("form", { className: "dpm-row dpm-search", onSubmit: event => {
          event.preventDefault();
          if (!query.trim()) return;
          action(async () => { setResult(await call("search", { query, source, project })); setSelection(null); });
        } },
          h("input", { type: "search", value: query, maxLength: 240, "aria-label": "搜索历史",
            placeholder: "搜索标题、项目或原话", onChange: e => { setQuery(e.target.value); setResult(null); } }),
          h("select", { value: project, "aria-label": "项目或工作区", onChange: e => changeFilter(setProject, e.target.value) },
            h("option", { value: "" }, "全部项目和工作区"),
            (data?.projects ?? []).map(item => h("option", { key: item, value: item }, item))),
          h("button", { disabled: busy || !query.trim() }, "搜索")),
        result && h("p", null, "匹配片段 ", result.hits.length,
          " · 本次读取 DSH 会话 ", result.dshScanned, result.dshMore ? "（范围限最近 16 条）" : "",
          result.dshSkipped ? " · 跳过 " + result.dshSkipped + " 条不可读会话" : ""),
        h("div", { className: "dpm-grid" },
          h("div", { className: "dpm-list" },
            rows.map(row => h("button", { type: "button", key: row.id + ":" + (row.position ?? ""),
              "aria-pressed": selection?.id === row.id && selection?.position === row.position, onClick: () => pick(row) },
              h("strong", null, row.title), h("small", null, labels[row.source], " · ", row.at.slice(0, 10), row.project && " · " + row.project),
              row.text && h("span", null, row.text))),
            !rows.length && h("p", null, data ? "暂无匹配会话。" : "正在读取会话…"),
            !result && data && h(Pager, { offset, total: data.total, move: setOffset })),
          detail ? h("article", { className: "dpm-detail" },
            h("h2", null, detail.title),
            h("p", null, labels[detail.source], " · ", detail.messages, " 条消息"),
            detail.source !== "dsh" && h("button", { disabled: busy, onClick: () => {
              if (window.confirm("从个人记忆删除这份导入的会话？")) action(async () => {
                await call("remove", { id: detail.id }); setSelection(null); setResult(null); setOffset(0); refresh();
              });
            } }, "移除导入记录"),
            detail.rows.map(m => h("section", { key: m.position,
              ref: selection?.position === m.position ? focused : null,
              "data-hit": selection?.position === m.position },
              h("small", null, m.role === "user" ? "用户" : "助手", " · #", m.position, m.at && " · " + m.at.slice(0, 10)),
              h("pre", null, m.text), m.clipped && h("small", null, "长消息仅预览前 32,000 字。"))),
            h(Pager, { offset: detail.offset, total: detail.messages,
              move: next => setSelection({ id: detail.id, offset: next }) })) :
            h("p", null, "选择会话或匹配片段以查看原文。")));
    }

    const css = `
      .dpm{box-sizing:border-box;height:100%;min-height:0;overflow:auto;padding:16px 24px;color:var(--dsw-alias-label-primary)}
      .dpm h1,.dpm h2{margin:0;font-size:19px}.dpm header{justify-content:space-between}
      .dpm button,.dpm input,.dpm select{font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:6px 9px;min-width:0}
      .dpm button,.dpm summary{cursor:pointer}.dpm button:disabled{opacity:.55;cursor:default}
      .dpm button[aria-pressed=true],.dpm-detail [data-hit=true]{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-brand-primary)}
      .dpm-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.dpm-counts,.dpm-search{margin:12px 0}
      .dpm-search input{flex:1}.dpm-search select{max-width:45%}
      .dpm-sources{padding:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}.dpm-sources form{padding-top:10px}
      .dpm-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.7fr);gap:16px}
      .dpm-list>button{width:100%;display:grid;gap:4px;text-align:left;margin-bottom:6px;overflow-wrap:anywhere}
      .dpm small{color:var(--dsw-alias-label-secondary)}.dpm-detail>section{border:1px solid var(--dsw-alias-border-l2);border-radius:6px;margin:8px 0;padding:10px}
      .dpm-detail pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}.dpm :focus-visible{outline:2px solid var(--dsw-alias-brand-primary)}
      @media(max-width:800px){.dpm-grid{grid-template-columns:1fr}}
    `;
    return {
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register({ name: "sidebar.panellist", id: "personal-memory", order: 43, label: () => "个人记忆" },
            () => h("span", { "aria-hidden": true }, "◫")));
        ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: "personal-memory" }, Panel));
      },
    };
  },
});

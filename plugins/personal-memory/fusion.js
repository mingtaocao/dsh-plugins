import { digestOf } from "./insights.js";
import { checkDuplicates, memoryEditSchema } from "./recap.js";

// Preserve technical punctuation (e.g. C++, --no-cache) and never infer
// equivalence across different workspaces from the wording alone.
const normalize = value => value.normalize("NFKC").toLowerCase().trim()
  .replace(/\s+/gu, " ").replace(/[。.!?]+$/u, "");
const negation = /不要再?|不允许|禁止|不得|不能|避免|不可|不使用|无需|\b(?:never|avoid|do not|don't|must not)\b/iu;
const core = text => text.replace(negation, "").replace(/^(?:默认|必须|总是|请|使用|always |must )+/iu, "").trim();

function grams(text) {
  const points = [...text];
  const result = new Set();
  for (let i = 1; i < points.length; i++) result.add(points[i - 1] + points[i]);
  return result;
}

function prepare(card) {
  const detail = normalize(card.detail), title = normalize(card.title);
  const base = core(detail);
  return { card, title, detail, base, negative: negation.test(detail), terms: grams(base) };
}

function classify(a, b) {
  const left = a.card.scope || "", right = b.card.scope || "";
  const same = left === right;
  if (!same && !(left && right && (left === "*" || right === "*"))) return;
  const rules = a.card.category === "rule" && b.card.category === "rule";
  if (!same && !rules) return;
  const opposite = a.negative !== b.negative;
  if (rules && a.title === b.title && a.detail !== b.detail)
    return { kind: "可能冲突", reason: "同名规则的内容不同" };
  if (rules && opposite && a.base && a.base === b.base)
    return { kind: "可能冲突", reason: "同一做法有相反的要求" };
  if (same && a.detail === b.detail) return { kind: "相似记忆", reason: "正文一致" };
  const [small, large] = a.terms.size < b.terms.size ? [a.terms, b.terms] : [b.terms, a.terms];
  const threshold = opposite ? 0.65 : 0.8;
  if (small.size < 3 || 2 * small.size < threshold * (small.size + large.size)) return;
  let common = 0;
  for (const term of small) if (large.has(term)) common++;
  if (2 * common < threshold * (small.size + large.size)) return;
  if (opposite && rules) return { kind: "可能冲突", reason: "相近规则中的否定表达不同" };
  if (same && !opposite) return { kind: "相似记忆", reason: "正文用词高度重合" };
}

export async function compareMemories(cards, signal, offset = 0) {
  const rows = cards.map(prepare);
  const conflicts = [], similar = [];
  // Keep only numeric pair indices until the requested page is known.
  for (let i = 0; i < rows.length; i++) {
    if (i % 8 === 0) {
      signal?.throwIfAborted();
      await new Promise(resolve => setImmediate(resolve));
    }
    for (let j = i + 1; j < rows.length; j++) {
      const result = classify(rows[i], rows[j]);
      if (!result) continue;
      const list = result.kind === "可能冲突" ? conflicts : similar;
      list.push(i * rows.length + j);
    }
  }
  const total = conflicts.length + similar.length;
  const start = Math.min(offset, Math.max(0, Math.floor((total - 1) / 30) * 30));
  const pairs = [];
  for (let n = start; n < Math.min(total, start + 30); n++) {
    const index = n < conflicts.length ? conflicts[n] : similar[n - conflicts.length];
    const i = Math.floor(index / rows.length), j = index % rows.length;
    pairs.push({ ...classify(rows[i], rows[j]), ids: [cards[i].id, cards[j].id],
      revision: digestOf([cards[i], cards[j]]) });
  }
  return { total, offset: start, pairs };
}

export function mergeMemories(memory, input) {
  if (memory.draft) throw Error("请先处理记忆草稿。");
  if (!Array.isArray(input.ids) || input.ids.length !== 2 || input.ids[0] === input.ids[1])
    throw Error("请选择两条不同的记忆。");
  const pair = input.ids.map(id => memory.cards.find(c => c.id === id));
  if (!pair.every(Boolean) || digestOf(pair) !== input.revision) throw Error("记忆已变化，请重新对照。");
  if (classify(...pair.map(prepare))?.kind !== "相似记忆") throw Error("仅同一范围的相似记忆可合并。");
  const [keep, other] = pair;
  const edit = memoryEditSchema.safeParse({ id: keep.id, scope: keep.scope, category: keep.category,
    title: input.title, detail: input.detail });
  if (!edit.success) throw Error("请核对合并后的标题和正文。");
  const refs = new Map();
  for (const ref of pair.flatMap(c => c.evidence)) {
    const key = JSON.stringify([ref.sessionId, ref.position]);
    if (refs.has(key) && refs.get(key).excerpt !== ref.excerpt) throw Error("同一出处存在不同版本，请先核对原文。");
    refs.set(key, ref);
  }
  if (refs.size > 32) throw Error("合并后超过 32 条出处，请保留两条记忆。");
  const updatedAt = new Date().toISOString();
  const merged = { ...keep, ...edit.data, reviewedAt: updatedAt, remindAt: undefined,
    evidence: [...refs.values()] };
  const cards = [merged, ...memory.cards.filter(c => !pair.includes(c))];
  checkDuplicates(cards, new Set([keep.id]));
  const bundles = memory.bundles?.map(b => ({ ...b,
    ids: [...new Set(b.ids.map(id => id === other.id ? keep.id : id))] }));
  return { ...memory, cards, bundles, updatedAt };
}

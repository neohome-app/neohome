/**
 * Expressions NeoHome : un petit langage sûr (aucun accès au système) pour le mode expert,
 * les conditions avancées et les appareils virtuels.
 *
 *   moyenne({trv-salon.temperature}, {trv-cuisine.temperature}) < 18 et {outside.temperature} < 5
 *   si({plug-chaudiere.on}, 1, 0)
 *   tendance({trv-salon.temperature}, 60) > 0.5      → a pris plus de 0,5 °C en une heure
 *   age({radiateur-chambre.temperature}) > 30  → valeur vieille de plus de 30 min
 *
 * Valeurs : nombres (point décimal), "textes", vrai / faux, {appareil.clé}.
 * Opérateurs : + - * / %, < <= > >= == !=, et / ou / non (ou && || !), parenthèses.
 */

export type Value = number | string | boolean | null;

export interface ExprContext {
  read: (deviceId: string, key: string) => unknown;
  /** Valeur d'une référence `minutes` plus tôt (pour tendance). */
  before?: (deviceId: string, key: string, minutesAgo: number) => number | null;
  /** Âge de la dernière valeur, en minutes. */
  age?: (deviceId: string, key: string) => number | null;
}

type Node =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "ref"; device: string; key: string }
  | { t: "un"; op: "-" | "!"; a: Node }
  | { t: "bin"; op: string; a: Node; b: Node }
  | { t: "call"; name: string; args: Node[] };

export class ExprError extends Error {
  constructor(
    message: string,
    readonly pos?: number,
  ) {
    super(message);
    this.name = "ExprError";
  }
}

type Tok = { k: "num" | "str" | "ref" | "id" | "op" | "(" | ")" | ","; v: string; p: number };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const m = /^\d*\.?\d+/.exec(src.slice(i));
      if (!m) throw new ExprError(`Nombre mal écrit à la position ${i + 1}`, i);
      out.push({ k: "num", v: m[0], p: i });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new ExprError("Guillemet non fermé", i);
      out.push({ k: "str", v: src.slice(i + 1, end), p: i });
      i = end + 1;
      continue;
    }
    if (c === "{") {
      const end = src.indexOf("}", i);
      if (end < 0) throw new ExprError("Accolade non fermée", i);
      out.push({ k: "ref", v: src.slice(i + 1, end).trim(), p: i });
      i = end + 1;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["<=", ">=", "==", "!=", "&&", "||"].includes(two)) {
      out.push({ k: "op", v: two, p: i });
      i += 2;
      continue;
    }
    if ("+-*/%<>!".includes(c)) {
      out.push({ k: "op", v: c, p: i });
      i++;
      continue;
    }
    if (c === "(" || c === ")" || c === ",") {
      out.push({ k: c, v: c, p: i });
      i++;
      continue;
    }
    const m = /^[a-zA-Zàâäéèêëîïôöùûüç_][\wàâäéèêëîïôöùûüç]*/.exec(src.slice(i));
    if (m) {
      out.push({ k: "id", v: m[0].toLowerCase(), p: i });
      i += m[0].length;
      continue;
    }
    throw new ExprError(`Caractère inattendu « ${c} » à la position ${i + 1}`, i);
  }
  return out;
}

const PREC: Record<string, number> = { "||": 1, ou: 1, "&&": 2, et: 2, "==": 3, "!=": 3, "<": 4, "<=": 4, ">": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6 };
const FUNCS: Record<string, [number, number]> = { moyenne: [1, 20], min: [1, 20], max: [1, 20], somme: [1, 20], arrondi: [1, 2], abs: [1, 1], si: [3, 3], entre: [3, 3], tendance: [2, 2], age: [1, 1] };

export function parse(src: string): Node {
  if (src.length > 1000) throw new ExprError("Expression trop longue (1 000 caractères au plus)");
  const toks = lex(src);
  let i = 0;
  const peek = () => toks[i];
  const opOf = (t: Tok | undefined) => (t && (t.k === "op" || (t.k === "id" && (t.v === "et" || t.v === "ou"))) ? t.v : null);

  function primary(): Node {
    const t = toks[i++];
    if (!t) throw new ExprError("Expression incomplète");
    if (t.k === "num") return { t: "num", v: Number(t.v) };
    if (t.k === "str") return { t: "str", v: t.v };
    if (t.k === "ref") {
      const m = /^([a-z0-9-]+)\.([\w-]+)$/i.exec(t.v);
      if (!m) throw new ExprError(`Référence invalide {${t.v}} : écris {appareil.clé}`, t.p);
      return { t: "ref", device: m[1]!, key: m[2]! };
    }
    if (t.k === "(") {
      const e = expr(0);
      if (toks[i++]?.k !== ")") throw new ExprError("Parenthèse fermante manquante", t.p);
      return e;
    }
    if (t.k === "op" && (t.v === "-" || t.v === "!")) return { t: "un", op: t.v, a: primary() };
    if (t.k === "id") {
      if (t.v === "vrai") return { t: "bool", v: true };
      if (t.v === "faux") return { t: "bool", v: false };
      if (t.v === "non") return { t: "un", op: "!", a: primary() };
      if (peek()?.k === "(") {
        const arity = FUNCS[t.v];
        if (!arity) throw new ExprError(`Fonction inconnue : ${t.v}`, t.p);
        i++;
        const args: Node[] = [];
        if (peek()?.k !== ")") {
          for (;;) {
            args.push(expr(0));
            if (peek()?.k === ",") i++;
            else break;
          }
        }
        if (toks[i++]?.k !== ")") throw new ExprError(`Parenthèse manquante après ${t.v}(`, t.p);
        if (args.length < arity[0] || args.length > arity[1]) throw new ExprError(`${t.v} attend ${arity[0] === arity[1] ? arity[0] : `${arity[0]} à ${arity[1]}`} argument(s)`, t.p);
        if ((t.v === "tendance" || t.v === "age") && args[0]!.t !== "ref") throw new ExprError(`${t.v} s'applique à une valeur d'appareil {appareil.clé}`, t.p);
        return { t: "call", name: t.v, args };
      }
      throw new ExprError(`Mot inconnu : ${t.v}`, t.p);
    }
    throw new ExprError(`« ${t.v} » inattendu à la position ${t.p + 1}`, t.p);
  }

  function expr(min: number): Node {
    let left = primary();
    for (;;) {
      const op = opOf(peek());
      if (!op || PREC[op] === undefined || PREC[op]! < min) break;
      i++;
      const right = expr(PREC[op]! + 1);
      left = { t: "bin", op: op === "et" ? "&&" : op === "ou" ? "||" : op, a: left, b: right };
    }
    return left;
  }

  const root = expr(0);
  if (i < toks.length) throw new ExprError(`« ${toks[i]!.v} » en trop à la position ${toks[i]!.p + 1}`, toks[i]!.p);
  return root;
}

const num = (v: Value) => (typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const truthy = (v: Value) => v !== null && v !== false && v !== 0 && v !== "";

export function evaluate(node: Node, ctx: ExprContext): Value {
  switch (node.t) {
    case "num":
    case "str":
    case "bool":
      return node.v;
    case "ref": {
      const v = ctx.read(node.device, node.key);
      return v === undefined ? null : (v as Value);
    }
    case "un": {
      const a = evaluate(node.a, ctx);
      if (node.op === "!") return !truthy(a);
      const n = num(a);
      return n === null ? null : -n;
    }
    case "bin": {
      if (node.op === "&&") return truthy(evaluate(node.a, ctx)) && truthy(evaluate(node.b, ctx));
      if (node.op === "||") return truthy(evaluate(node.a, ctx)) || truthy(evaluate(node.b, ctx));
      const a = evaluate(node.a, ctx);
      const b = evaluate(node.b, ctx);
      if (node.op === "==") return a === b || (num(a) !== null && num(a) === num(b)) || String(a) === String(b);
      if (node.op === "!=") return !(a === b || (num(a) !== null && num(a) === num(b)) || String(a) === String(b));
      const x = num(a);
      const y = num(b);
      if (x === null || y === null) return node.op === "+" && (typeof a === "string" || typeof b === "string") ? `${a ?? ""}${b ?? ""}` : null;
      switch (node.op) {
        case "+": return x + y;
        case "-": return x - y;
        case "*": return x * y;
        case "/": return y === 0 ? null : x / y;
        case "%": return y === 0 ? null : x % y;
        case "<": return x < y;
        case "<=": return x <= y;
        case ">": return x > y;
        case ">=": return x >= y;
      }
      return null;
    }
    case "call": {
      const vals = () => node.args.map((a) => num(evaluate(a, ctx))).filter((v): v is number => v !== null);
      switch (node.name) {
        case "moyenne": {
          const v = vals();
          return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
        }
        case "somme": {
          const v = vals();
          return v.length ? v.reduce((s, x) => s + x, 0) : null;
        }
        case "min": {
          const v = vals();
          return v.length ? Math.min(...v) : null;
        }
        case "max": {
          const v = vals();
          return v.length ? Math.max(...v) : null;
        }
        case "abs": {
          const v = num(evaluate(node.args[0]!, ctx));
          return v === null ? null : Math.abs(v);
        }
        case "arrondi": {
          const v = num(evaluate(node.args[0]!, ctx));
          const d = node.args[1] ? (num(evaluate(node.args[1], ctx)) ?? 0) : 0;
          return v === null ? null : Math.round(v * 10 ** d) / 10 ** d;
        }
        case "si":
          return truthy(evaluate(node.args[0]!, ctx)) ? evaluate(node.args[1]!, ctx) : evaluate(node.args[2]!, ctx);
        case "entre": {
          const [v, a, b] = node.args.map((x) => num(evaluate(x, ctx))) as [number | null, number | null, number | null];
          return v !== null && a !== null && b !== null && v >= Math.min(a, b) && v <= Math.max(a, b);
        }
        case "tendance": {
          const r = node.args[0] as Extract<Node, { t: "ref" }>;
          const now = num(evaluate(r, ctx));
          const mins = num(evaluate(node.args[1]!, ctx));
          const then = mins === null ? null : (ctx.before?.(r.device, r.key, mins) ?? null);
          return now === null || then === null ? null : now - then;
        }
        case "age": {
          const r = node.args[0] as Extract<Node, { t: "ref" }>;
          return ctx.age?.(r.device, r.key) ?? null;
        }
      }
      return null;
    }
  }
}

/** Références {appareil.clé} utilisées par une expression (pour l'interface et les recalculs). */
export function refsOf(node: Node): Array<{ device: string; key: string }> {
  switch (node.t) {
    case "ref":
      return [{ device: node.device, key: node.key }];
    case "un":
      return refsOf(node.a);
    case "bin":
      return [...refsOf(node.a), ...refsOf(node.b)];
    case "call":
      return node.args.flatMap(refsOf);
    default:
      return [];
  }
}

export function run(src: string, ctx: ExprContext): Value {
  return evaluate(parse(src), ctx);
}

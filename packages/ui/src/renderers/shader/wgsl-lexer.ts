/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export type WgslTokenKind = 'ident' | 'number' | 'op' | 'punct' | 'eof';

export interface WgslToken {
  readonly kind: WgslTokenKind;
  readonly value: string;
}

export interface TypedGlslExpr {
  readonly code: string;
  readonly type: string;
}

const MULTI_CHAR_OPS = new Set([
  '->',
  '<=',
  '>=',
  '==',
  '!=',
  '&&',
  '||',
  '<<',
  '>>',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
]);

export const GENERIC_EXPR_HEADS = new Set([
  'vec2',
  'vec3',
  'vec4',
  'mat2x2',
  'mat3x3',
  'mat4x4',
  'array',
  'bitcast',
]);

export const SCALAR_CTORS: Readonly<Record<string, string>> = {
  f32: 'float',
  i32: 'int',
  u32: 'uint',
  bool: 'bool',
  vec2f: 'vec2',
  vec3f: 'vec3',
  vec4f: 'vec4',
  vec2i: 'ivec2',
  vec3i: 'ivec3',
  vec4i: 'ivec4',
  vec2u: 'uvec2',
  vec3u: 'uvec3',
  vec4u: 'uvec4',
  mat2x2f: 'mat2',
  mat3x3f: 'mat3',
  mat4x4f: 'mat4',
};

/** GLSL ES 3.00 reserved identifiers that are legal WGSL parameter/variable names. */
const GLSL_RESERVED_IDENTIFIERS = new Set([
  'input',
  'output',
  'sample',
  'filter',
  'common',
  'partition',
  'active',
  'asm',
  'class',
  'union',
  'enum',
  'typedef',
  'template',
  'this',
  'resource',
  'goto',
  'inline',
  'noinline',
  'public',
  'static',
  'extern',
  'external',
  'interface',
  'long',
  'short',
  'half',
  'fixed',
  'unsigned',
  'superp',
  'sizeof',
  'cast',
  'namespace',
  'using',
]);

export const SHADER_INPUT_FIELDS: Readonly<Record<string, string>> = {
  position: 'vec2',
  size: 'vec2',
  uv: 'vec2',
  device_position: 'vec2',
  device_size: 'vec2',
  frag_coord: 'vec2',
  scale_factor: 'float',
  time: 'float',
  distance: 'float',
  corner_radii: 'vec4',
  params: 'array:vec4:4',
  colors: 'array:vec4:4',
};

export const PRELUDE_RETURN_TYPES: Readonly<Record<string, string>> = {
  sd_rounded_rect: 'float',
  coverage: 'float',
  rotate: 'vec2',
  hash_u32: 'uint',
  hash2d_u32: 'uint',
  hash2d: 'float',
  hash2d_vec: 'vec2',
  value_noise: 'float',
  gradient_noise: 'float',
  fbm: 'float',
  bayer: 'float',
  interleaved_noise: 'float',
  dither: 'vec3',
  srgb_to_linear: 'vec3',
  linear_to_srgb: 'vec3',
  linear_to_oklab: 'vec3',
  oklab_to_linear: 'vec3',
  mix_oklab: 'vec3',
  sample_backdrop: 'vec4',
  length: 'float',
  distance: 'float',
  dot: 'float',
  determinant: 'float',
  cross: 'vec3',
};

export function tokenizeWgsl(source: string): WgslToken[] {
  const tokens: WgslToken[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i + 1 < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = Math.min(n, i + 2);
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < n && /[A-Za-z0-9_]/.test(source[i]!)) i += 1;
      tokens.push({ kind: 'ident', value: source.slice(start, i) });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(source[i + 1]!))) {
      const start = i;
      if (ch === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        i += 2;
        while (i < n && /[0-9a-fA-F]/.test(source[i]!)) i += 1;
        if (i < n && (source[i] === 'u' || source[i] === 'i')) i += 1;
      } else {
        while (i < n && /[0-9]/.test(source[i]!)) i += 1;
        if (i < n && source[i] === '.' && source[i + 1] !== '.') {
          i += 1;
          while (i < n && /[0-9]/.test(source[i]!)) i += 1;
        }
        if (i < n && (source[i] === 'e' || source[i] === 'E')) {
          i += 1;
          if (i < n && (source[i] === '+' || source[i] === '-')) i += 1;
          while (i < n && /[0-9]/.test(source[i]!)) i += 1;
        }
        if (i < n && (source[i] === 'f' || source[i] === 'u' || source[i] === 'i')) i += 1;
      }
      tokens.push({ kind: 'number', value: source.slice(start, i) });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (MULTI_CHAR_OPS.has(two)) {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    tokens.push({ kind: '(){}[],;:.@'.includes(ch) ? 'punct' : 'op', value: ch });
    i += 1;
  }
  tokens.push({ kind: 'eof', value: '' });
  return tokens;
}

export function mangleGlslIdent(name: string): string {
  return GLSL_RESERVED_IDENTIFIERS.has(name) ? `wgsl_${name}` : name;
}

export function isGlslVecType(type: string): boolean {
  return /^(?:[iub])?vec[234]$/.test(type);
}

export function vecScalarElem(type: string): string {
  if (type.startsWith('ivec')) return 'int';
  if (type.startsWith('uvec')) return 'uint';
  if (type.startsWith('bvec')) return 'bool';
  return 'float';
}

export function makeVecType(scalar: string, width: number): string {
  if (width === 1) return scalar;
  if (scalar === 'int') return `ivec${width}`;
  if (scalar === 'uint') return `uvec${width}`;
  if (scalar === 'bool') return `bvec${width}`;
  return `vec${width}`;
}

export function vecWidth(type: string): number {
  const m = /vec([234])$/.exec(type);
  return m ? Number(m[1]) : 1;
}

export function formatGlslDecl(type: string, name: string): string {
  if (type.startsWith('array:')) {
    const [, elem, count] = type.split(':');
    return `${elem} ${name}[${count}]`;
  }
  return `${type} ${name}`;
}

export function formatGlslArrayCtor(type: string, args: readonly string[]): string {
  const [, elem, count] = type.split(':');
  return `${elem}[${count}](${args.join(', ')})`;
}

export function formatWgslNumber(raw: string): TypedGlslExpr {
  if (raw.endsWith('u')) return { code: raw, type: 'uint' };
  if (raw.endsWith('i')) return { code: raw.slice(0, -1), type: 'int' };
  if (raw.endsWith('f')) {
    const body = raw.slice(0, -1);
    return { code: body.includes('.') || /[eE]/.test(body) ? body : `${body}.0`, type: 'float' };
  }
  if (raw.includes('.') || /[eE]/.test(raw)) return { code: raw, type: 'float' };
  return { code: raw, type: 'int' };
}

export function defaultZeroForGlslType(type: string): string {
  if (type === 'int') return '0';
  if (type === 'uint') return '0u';
  if (type === 'bool') return 'false';
  if (type === 'float') return '0.0';
  if (type.startsWith('ivec')) return `${type}(0)`;
  if (type.startsWith('uvec')) return `${type}(0u)`;
  if (type.startsWith('bvec')) return `${type}(false)`;
  return `${type}(0.0)`;
}

export function coerceGlslInit(targetType: string, init: TypedGlslExpr): string {
  if (targetType === 'float' && init.type === 'int' && /^-?\d+$/.test(init.code)) {
    return `${init.code}.0`;
  }
  return init.code;
}

export function mergeGlslArithType(left: string, right: string): string {
  if (left.startsWith('mat') && isGlslVecType(right)) return right;
  if (isGlslVecType(left) && right.startsWith('mat')) return left;
  if (isGlslVecType(left)) return left;
  if (isGlslVecType(right)) return right;
  return left === 'float' || right === 'float' ? 'float' : left;
}

export function emitGlslBitcast(target: string, arg: TypedGlslExpr): TypedGlslExpr {
  if (target === 'uint') {
    return {
      code: arg.type === 'float' ? `floatBitsToUint(${arg.code})` : `uint(${arg.code})`,
      type: 'uint',
    };
  }
  if (target === 'int') {
    return {
      code: arg.type === 'float' ? `floatBitsToInt(${arg.code})` : `int(${arg.code})`,
      type: 'int',
    };
  }
  if (target === 'float') {
    const code =
      arg.type === 'uint'
        ? `uintBitsToFloat(${arg.code})`
        : arg.type === 'int'
          ? `intBitsToFloat(${arg.code})`
          : `float(${arg.code})`;
    return { code, type: 'float' };
  }
  return { code: `${target}(${arg.code})`, type: target };
}

export function emitGlslCall(
  rawName: string,
  args: readonly TypedGlslExpr[],
  structs: ReadonlyMap<string, Readonly<Record<string, string>>>,
  fnReturns: ReadonlyMap<string, string>,
): TypedGlslExpr {
  const argCodes = args.map((a) => a.code).join(', ');
  if (SCALAR_CTORS[rawName]) {
    const glslType = SCALAR_CTORS[rawName]!;
    return {
      code: args.length ? `${glslType}(${argCodes})` : defaultZeroForGlslType(glslType),
      type: glslType,
    };
  }
  if (rawName === 'select') {
    const resultType = isGlslVecType(args[1]?.type ?? '')
      ? args[1]!.type
      : (args[0]?.type ?? 'float');
    return { code: `gpui_select(${argCodes})`, type: resultType };
  }
  if (rawName === 'saturate') {
    return { code: `gpui_saturate(${argCodes})`, type: args[0]?.type ?? 'float' };
  }
  if (rawName === 'atan2') {
    return { code: `atan(${argCodes})`, type: args[0]?.type ?? 'float' };
  }
  if (structs.has(rawName)) return { code: `${rawName}(${argCodes})`, type: rawName };
  const knownReturn = fnReturns.get(rawName);
  if (knownReturn) return { code: `${mangleGlslIdent(rawName)}(${argCodes})`, type: knownReturn };
  if (rawName === 'smoothstep') {
    return { code: `smoothstep(${argCodes})`, type: args[2]?.type ?? args[0]?.type ?? 'float' };
  }
  if (rawName === 'step') {
    return { code: `step(${argCodes})`, type: args[1]?.type ?? args[0]?.type ?? 'float' };
  }
  const inferred = args.find((a) => isGlslVecType(a.type))?.type ?? args[0]?.type ?? 'float';
  return { code: `${mangleGlslIdent(rawName)}(${argCodes})`, type: inferred };
}

export class WgslTokenCursor {
  private readonly tokens: readonly WgslToken[];
  pos = 0;

  constructor(tokens: readonly WgslToken[]) {
    this.tokens = tokens;
  }

  peek(): WgslToken {
    return this.tokens[this.pos] ?? { kind: 'eof', value: '' };
  }

  next(): WgslToken {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos += 1;
    return tok;
  }

  isEof(): boolean {
    return this.peek().kind === 'eof';
  }

  check(value: string): boolean {
    return this.peek().value === value;
  }

  consume(value: string): boolean {
    if (!this.check(value)) return false;
    this.next();
    return true;
  }

  expect(value: string): void {
    if (!this.consume(value)) {
      throw new Error(
        `WGSL->GLSL transpile error: expected '${value}', got '${this.peek().value}'`,
      );
    }
  }

  expectIdent(): string {
    const tok = this.next();
    if (tok.kind !== 'ident') {
      throw new Error(`WGSL->GLSL transpile error: expected identifier, got '${tok.value}'`);
    }
    return tok.value;
  }

  skipBalanced(open: string, close: string): void {
    if (!this.consume(open)) return;
    let depth = 1;
    while (!this.isEof() && depth > 0) {
      const v = this.next().value;
      if (v === open) depth += 1;
      else if (v === close) depth -= 1;
    }
  }

  skipAttributes(): void {
    while (this.consume('@')) {
      this.next();
      if (this.check('(')) this.skipBalanced('(', ')');
    }
  }
}

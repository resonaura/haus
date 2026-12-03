/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  GENERIC_EXPR_HEADS,
  PRELUDE_RETURN_TYPES,
  SCALAR_CTORS,
  SHADER_INPUT_FIELDS,
  WgslTokenCursor,
  coerceGlslInit,
  defaultZeroForGlslType,
  emitGlslBitcast,
  emitGlslCall,
  formatGlslArrayCtor,
  formatGlslDecl,
  formatWgslNumber,
  isGlslVecType,
  makeVecType,
  mangleGlslIdent,
  mergeGlslArithType,
  tokenizeWgsl,
  vecScalarElem,
  vecWidth,
  type TypedGlslExpr,
} from './wgsl-lexer.js';

const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=']);

const VEC_REL_FNS: Readonly<Record<string, string>> = {
  '<': 'lessThan',
  '<=': 'lessThanEqual',
  '>': 'greaterThan',
  '>=': 'greaterThanEqual',
  '==': 'equal',
  '!=': 'notEqual',
};

const BINARY_PRECEDENCE: readonly (readonly string[])[] = [
  ['||'],
  ['&&'],
  ['|'],
  ['^'],
  ['&'],
  ['==', '!='],
  ['<', '<=', '>', '>='],
  ['<<', '>>'],
  ['+', '-'],
  ['*', '/', '%'],
];

class WgslTranspiler {
  private readonly c: WgslTokenCursor;
  private readonly structs = new Map<string, Readonly<Record<string, string>>>([
    ['ShaderInput', SHADER_INPUT_FIELDS],
  ]);
  private readonly fnReturns = new Map<string, string>(Object.entries(PRELUDE_RETURN_TYPES));
  private readonly scopes: Array<Map<string, string>> = [new Map()];

  constructor(source: string) {
    this.c = new WgslTokenCursor(tokenizeWgsl(source));
  }

  transpile(): string {
    this.prescanDeclarations();
    this.c.pos = 0;
    const out: string[] = [];
    while (!this.c.isEof()) {
      this.c.skipAttributes();
      if (this.c.isEof()) break;
      const kw = this.c.peek().value;
      if (kw === 'struct') out.push(this.parseStruct());
      else if (kw === 'fn') out.push(this.parseFn());
      else if (kw === 'const' || kw === 'let' || kw === 'var') out.push(this.parseVarDecl(0, true));
      else this.c.next();
    }
    return out.join('\n\n');
  }

  private prescanDeclarations(): void {
    this.c.pos = 0;
    while (!this.c.isEof()) {
      this.c.skipAttributes();
      const kw = this.c.peek().value;
      if (kw === 'struct') {
        this.c.next();
        const name = this.c.expectIdent();
        const fields: Record<string, string> = {};
        if (this.c.consume('{')) {
          while (!this.c.isEof() && !this.c.check('}')) {
            this.c.skipAttributes();
            const fName = this.c.expectIdent();
            this.c.expect(':');
            fields[fName] = this.parseType();
            this.c.consume(',');
          }
          this.c.consume('}');
        }
        this.structs.set(name, fields);
      } else if (kw === 'fn') {
        this.c.next();
        const name = this.c.expectIdent();
        this.c.skipBalanced('(', ')');
        let ret = 'void';
        if (this.c.consume('->')) {
          this.c.skipAttributes();
          ret = this.parseType();
        }
        this.fnReturns.set(name, ret);
        this.c.skipBalanced('{', '}');
      } else {
        this.c.next();
      }
    }
  }

  private parseStruct(): string {
    this.c.expect('struct');
    const name = this.c.expectIdent();
    this.c.expect('{');
    const lines: string[] = [];
    while (!this.c.isEof() && !this.c.check('}')) {
      this.c.skipAttributes();
      const fName = this.c.expectIdent();
      this.c.expect(':');
      lines.push(`    ${formatGlslDecl(this.parseType(), fName)};`);
      this.c.consume(',');
    }
    this.c.expect('}');
    return `struct ${name} {\n${lines.join('\n')}\n};`;
  }

  private parseFn(): string {
    this.c.expect('fn');
    const name = mangleGlslIdent(this.c.expectIdent());
    this.c.expect('(');
    const params: string[] = [];
    this.scopes.push(new Map());
    while (!this.c.isEof() && !this.c.check(')')) {
      this.c.skipAttributes();
      const rawParam = this.c.expectIdent();
      this.c.expect(':');
      const pType = this.parseType();
      this.scopes[this.scopes.length - 1]!.set(rawParam, pType);
      params.push(formatGlslDecl(pType, mangleGlslIdent(rawParam)));
      if (!this.c.consume(',')) break;
    }
    this.c.expect(')');
    let retType = 'void';
    if (this.c.consume('->')) {
      this.c.skipAttributes();
      retType = this.parseType();
    }
    const body = this.parseBlock(1);
    this.scopes.pop();
    return `${retType} ${name}(${params.join(', ')}) ${body}`;
  }

  private parseBlock(indent: number): string {
    this.c.expect('{');
    this.scopes.push(new Map());
    const pad = '    '.repeat(indent);
    const stmts: string[] = [];
    while (!this.c.isEof() && !this.c.check('}')) {
      const stmt = this.parseStmt(indent);
      if (stmt) stmts.push(`${pad}${stmt}`);
    }
    this.c.expect('}');
    this.scopes.pop();
    return `{\n${stmts.join('\n')}\n${'    '.repeat(Math.max(0, indent - 1))}}`;
  }

  private parseStmt(indent: number): string {
    const val = this.c.peek().value;
    if (val === ';') {
      this.c.next();
      return '';
    }
    if (val === '{') return this.parseBlock(indent + 1);
    if (val === 'let' || val === 'var' || val === 'const') {
      return this.parseVarDecl(this.scopes.length - 1, true);
    }
    if (val === 'return') {
      this.c.next();
      if (this.c.consume(';')) return 'return;';
      const expr = this.parseExpr();
      this.c.consume(';');
      return `return ${expr.code};`;
    }
    if (val === 'break' || val === 'continue') {
      this.c.next();
      this.c.consume(';');
      return `${val};`;
    }
    if (val === 'if') return this.parseIf(indent);
    if (val === 'for') return this.parseFor(indent);
    if (val === 'while') return this.parseWhile(indent);
    const expr = this.parseExpr();
    this.c.consume(';');
    return `${expr.code};`;
  }

  private parseVarDecl(scopeIdx: number, consumeSemi: boolean): string {
    const kw = this.c.next().value;
    const rawName = this.c.expectIdent();
    const name = mangleGlslIdent(rawName);
    const explicitType = this.c.consume(':') ? this.parseType() : undefined;
    const init = this.c.consume('=') ? this.parseExpr() : undefined;
    if (consumeSemi) this.c.consume(';');
    const type = explicitType ?? init?.type ?? 'float';
    this.scopes[scopeIdx]!.set(rawName, type);
    const qual = kw === 'const' ? 'const ' : '';
    const semi = consumeSemi ? ';' : '';
    return init
      ? `${qual}${formatGlslDecl(type, name)} = ${coerceGlslInit(type, init)}${semi}`
      : `${qual}${formatGlslDecl(type, name)}${semi}`;
  }

  private parseIf(indent: number): string {
    this.c.expect('if');
    const cond = this.parseExpr();
    let out = `if (${cond.code}) ${this.parseBlock(indent + 1)}`;
    if (this.c.consume('else')) {
      out += this.c.check('if')
        ? ` else ${this.parseIf(indent)}`
        : ` else ${this.parseBlock(indent + 1)}`;
    }
    return out;
  }

  private parseWhile(indent: number): string {
    this.c.expect('while');
    const cond = this.parseExpr();
    return `while (${cond.code}) ${this.parseBlock(indent + 1)}`;
  }

  private parseFor(indent: number): string {
    this.c.expect('for');
    const hasParen = this.c.consume('(');
    this.scopes.push(new Map());
    let init = '';
    if (!this.c.check(';')) {
      const kw = this.c.peek().value;
      init =
        kw === 'var' || kw === 'let'
          ? this.parseVarDecl(this.scopes.length - 1, false)
          : this.parseExpr().code;
    }
    this.c.expect(';');
    const cond = this.c.check(';') ? '' : this.parseExpr().code;
    this.c.expect(';');
    const update =
      (hasParen && this.c.check(')')) || (!hasParen && this.c.check('{'))
        ? ''
        : this.parseExpr().code;
    if (hasParen) this.c.expect(')');
    const body = this.parseBlock(indent + 1);
    this.scopes.pop();
    return `for (${init}; ${cond}; ${update}) ${body}`;
  }

  private parseType(): string {
    const head = this.c.expectIdent();
    if (head === 'array' && this.c.consume('<')) {
      const elem = this.parseType();
      this.c.expect(',');
      const count = this.c.next().value.replace(/[ui]$/, '');
      this.c.consume(',');
      this.c.expect('>');
      return `array:${elem}:${count}`;
    }
    if ((head === 'vec2' || head === 'vec3' || head === 'vec4') && this.c.consume('<')) {
      const elem = this.parseType();
      this.c.expect('>');
      return makeVecType(elem, Number(head[3]));
    }
    if ((head === 'mat2x2' || head === 'mat3x3' || head === 'mat4x4') && this.c.consume('<')) {
      this.parseType();
      this.c.expect('>');
      return `mat${head[3]}`;
    }
    return SCALAR_CTORS[head] ?? head;
  }

  private parseExpr(): TypedGlslExpr {
    const left = this.parseBinary(0);
    const op = this.c.peek().value;
    if (ASSIGN_OPS.has(op)) {
      this.c.next();
      const right = this.parseExpr();
      return { code: `${left.code} ${op} ${right.code}`, type: left.type };
    }
    return left;
  }

  private parseBinary(level: number): TypedGlslExpr {
    if (level >= BINARY_PRECEDENCE.length) return this.parseUnary();
    const ops = BINARY_PRECEDENCE[level]!;
    let left = this.parseBinary(level + 1);
    while (ops.includes(this.c.peek().value)) {
      const op = this.c.next().value;
      const right = this.parseBinary(level + 1);
      if (VEC_REL_FNS[op]) {
        if (isGlslVecType(left.type) || isGlslVecType(right.type)) {
          const w = Math.max(vecWidth(left.type), vecWidth(right.type));
          left = { code: `${VEC_REL_FNS[op]}(${left.code}, ${right.code})`, type: `bvec${w}` };
        } else {
          left = { code: `${left.code} ${op} ${right.code}`, type: 'bool' };
        }
      } else if (op === '||' || op === '&&') {
        left = { code: `${left.code} ${op} ${right.code}`, type: 'bool' };
      } else if (op === '|' || op === '^' || op === '&' || op === '<<' || op === '>>') {
        left = { code: `${left.code} ${op} ${right.code}`, type: left.type };
      } else {
        const merged = mergeGlslArithType(left.type, right.type);
        const code =
          op === '%' && (merged === 'float' || merged.startsWith('vec'))
            ? `mod(${left.code}, ${right.code})`
            : `${left.code} ${op} ${right.code}`;
        left = { code, type: merged };
      }
    }
    return left;
  }

  private parseUnary(): TypedGlslExpr {
    if (this.c.check('-') || this.c.check('+') || this.c.check('!') || this.c.check('~')) {
      const op = this.c.next().value;
      const inner = this.parseUnary();
      return { code: `${op}${inner.code}`, type: op === '!' ? 'bool' : inner.type };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): TypedGlslExpr {
    let expr = this.parsePrimary();
    while (true) {
      if (this.c.consume('.')) {
        const field = this.c.expectIdent();
        const structFields = this.structs.get(expr.type);
        const nextType =
          structFields?.[field] ??
          (isGlslVecType(expr.type)
            ? makeVecType(vecScalarElem(expr.type), field.length)
            : 'float');
        expr = { code: `${expr.code}.${field}`, type: nextType };
      } else if (this.c.consume('[')) {
        const idx = this.parseExpr();
        this.c.expect(']');
        const elemType = expr.type.startsWith('array:')
          ? (expr.type.split(':')[1] ?? 'float')
          : isGlslVecType(expr.type)
            ? vecScalarElem(expr.type)
            : 'float';
        expr = { code: `${expr.code}[${idx.code}]`, type: elemType };
      } else if (this.c.check('++') || this.c.check('--')) {
        expr = { code: `${expr.code}${this.c.next().value}`, type: expr.type };
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePrimary(): TypedGlslExpr {
    const tok = this.c.peek();
    if (tok.kind === 'number') {
      this.c.next();
      return formatWgslNumber(tok.value);
    }
    if (tok.value === 'true' || tok.value === 'false') {
      this.c.next();
      return { code: tok.value, type: 'bool' };
    }
    if (this.c.consume('(')) {
      const inner = this.parseExpr();
      this.c.expect(')');
      return { code: `(${inner.code})`, type: inner.type };
    }
    if (tok.kind === 'ident') {
      this.c.next();
      const rawName = tok.value;
      if (GENERIC_EXPR_HEADS.has(rawName) && this.c.check('<')) {
        this.c.pos -= 1;
        if (rawName === 'bitcast') return this.parseBitcast();
        const type = this.parseType();
        const args = this.parseCallArgs();
        if (type.startsWith('array:')) {
          return {
            code: formatGlslArrayCtor(
              type,
              args.map((a) => a.code),
            ),
            type,
          };
        }
        return {
          code: args.length
            ? `${type}(${args.map((a) => a.code).join(', ')})`
            : defaultZeroForGlslType(type),
          type,
        };
      }
      if (this.c.check('(')) {
        return emitGlslCall(rawName, this.parseCallArgs(), this.structs, this.fnReturns);
      }
      return { code: mangleGlslIdent(rawName), type: this.lookupVar(rawName) };
    }
    this.c.next();
    return { code: tok.value, type: 'float' };
  }

  private parseBitcast(): TypedGlslExpr {
    this.c.expect('bitcast');
    this.c.expect('<');
    const target = this.parseType();
    this.c.expect('>');
    return emitGlslBitcast(target, this.parseCallArgs()[0] ?? { code: '0', type: 'int' });
  }

  private parseCallArgs(): TypedGlslExpr[] {
    this.c.expect('(');
    const args: TypedGlslExpr[] = [];
    while (!this.c.isEof() && !this.c.check(')')) {
      args.push(this.parseExpr());
      if (!this.c.consume(',')) break;
    }
    this.c.expect(')');
    return args;
  }

  private lookupVar(name: string): string {
    for (let i = this.scopes.length - 1; i >= 0; i -= 1) {
      const hit = this.scopes[i]!.get(name);
      if (hit) return hit;
    }
    return 'float';
  }
}

/**
 * Transpiles a GPUI-dialect WGSL fragment shader (`fn shade(input: ShaderInput) -> vec4<f32>`)
 * into standard GLSL ES 3.00 functions so Web/Electron and GPUIX share one canonical shader source.
 */
export function transpileGpuiWgslToGlsl(wgslSource: string): string {
  return new WgslTranspiler(wgslSource).transpile();
}

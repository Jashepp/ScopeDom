"use strict";
/** @typedef {import('../scopedom.js').default} ScopeDom */

/**
 * Plugin for expression piping: adds `|` pipe syntax to expressions.
 * 
 * An expression-modifier plugin (it works only via the `onExpression` hook -
 * no `onConnect`, no `onDisconnect`, no element state). It rewrites the expression
 * string in-place, before execExpression compiles it, so DOM scanning is unchanged.
 * 
 * Enables pipe syntax in expressions (eg, `count | $format.number`):
 *   a | b                      = b(a)
 *   a | b :arg1 :arg2          = b(a, arg1, arg2)   (`:` splits arguments)
 *   a | b | c                  = c(b(a))            (left-to-right chaining)
 *   data | (v => v * 2)        = (v => v * 2)(data) (pipe into an arrow function)
 * 
 * It rewrites a piped expression into a nested method-call chain. Boundary
 * detection runs two passes: a fast pass for simple pipes (matching a single `|`
 * but not `||`), then a JS-aware full pass that ignores `|` inside string and
 * template literals, regex literals and comments.
 * 
 * @class pluginPipeExp
 */
export class pluginPipeExp {
	
	/**
	 * Plugin name identifier.
	 * @returns {string} Always `'pipe-expression'`
	 */
	get name(){ return 'pipe-expression'; }
	static get name(){ return 'pipe-expression'; }
	
	/** @type {ScopeDom} ScopeDom class */
	ScopeDom;
	/** @type {ScopeDom} ScopeDom instance */
	instance;
	
	/**
	 * @param {Object} ScopeDom The ScopeDom class
	 * @param {Object} instance The ScopeDom instance
	 */
	constructor(ScopeDom,instance){
		this.ScopeDom = ScopeDom;
		this.instance = instance;
	}
	
	/**
	 * Called when an expression is encountered.
	 * Parses pipe syntax and transforms the expression in-place.
	 * 
	 * When an expression contains the pipe `|` character:
	 * 1. Identifies pipe boundaries in the expression (fast pass for simple pipes, full pass for complex).
	 * 2. Parses each piped segment as a method call with optional arguments (using `:` as the argument separator).
	 * 3. Transforms the expression into a nested method call chain and modifies `expressionObj.expression` in-place.
	 * 
	 * For example, the expression `data | $format.number:2 | $display.bold` is transformed into:
	 * `$display.bold($format.number(data,2))`
	 * 
	 * This plugin modifies `expressionObj.expression` in-place before the expression is compiled by execExpression.
	 * 
	 * @param {Object} expInfo The expression info object (contains expressionObj.expression which is mutated)
	 */
	onExpression(expInfo){
		let { instance, element, elementScopeCtrl, expressionObj } = expInfo;
		let { expression, mainScopes, otherScopes, options } = expressionObj;
		let hasPipe = expression.includes('|');
		if(hasPipe){
			let positions = this.#getPipeBoundaries(expression);
			let finalStack = [];
			if(positions?.size>0){
				let stack = this.#getStackFromPositions(expression,positions);
				finalStack.push(stack[0])
				// Parse methods & arguments
				for(let i=1,l=stack.length; i<l; i++){
					let exp = stack[i], hasParts = exp.includes(':'), newExp = exp;
					let innerFn = exp, innerArgs = "";
					if(hasParts){
						let innerPositions = this.#jsExpressionBoundariesFullPass(exp,":");
						if(innerPositions?.size>0){
							let stack = this.#getStackFromPositions(exp,innerPositions);
							for(let j=0,k=stack.length; j<k; j++){
								let innerExp = stack[j];
								if(j===0) innerFn = innerExp;
								else if(j===1) innerArgs = `(${innerExp})`;
								else innerArgs += `,(${innerExp})`;
							}
						}
					}
					finalStack.push([innerFn,innerArgs]);
				}
				// Combine into final expression
				let finalExp = this.#reduceFinalStack(finalStack);
				expressionObj.expression = finalExp;
			}
		}
	}
	
	/**
	 * Reduces a stack of method/argument pairs into a chained method call expression.
	 * 
	 * Transforms a stack like `[["data"],["$format","2"]]` into `"$format(data,2)"`.
	 * 
	 * @private
	 * @param {Array<string | [string, string]>} stack - Stack where [0] is the bare base-expression string and each (i>=1) is a [method, args] pair
	 * @returns {string} The reduced expression string
	 */
	#reduceFinalStack(stack){
		let strStart = '', strEnd = '';
		for(let i=1,l=stack.length; i<l; i++){
			let [ method, args ] = stack[i];
			strStart = `${method}(${strStart}`;
			strEnd = `${strEnd}${args?','+args:''})`;
		}
		return `${strStart}(${stack[0]})${strEnd}`;
	}
	
	/**
	 * Builds a stack of expression segments from pipe boundary positions.
	 * 
	 * @private
	 * @param {string} exp The expression string
	 * @param {Set<number>} positions Set of pipe character positions
	 * @returns {string[]} Array of expression segments
	 */
	#getStackFromPositions(exp,positions){
		let stack = [], lastPos = 0;
		for(let pos of positions.values()){
			let str = exp.substring(lastPos,pos).trim();
			if(str.length>0) stack.push(str);
			lastPos = pos+1;
		}
		stack.push(exp.substring(lastPos).trim());
		return stack;
	}
	
	/**
	 * Determines pipe boundaries in an expression.
	 * 
	 * Uses pipeBoundariesFastPass for simple expressions, jsExpressionBoundariesFullPass for complex ones.
	 * 
	 * @private
	 * @param {string} expr The expression string
	 * @returns {Set<number>} Set of pipe boundary positions
	 */
	#getPipeBoundaries(expr){
		let needsFullPass = expr.includes('"') || expr.includes("'") || expr.includes('`') || expr.includes('/') || expr.includes('{') || expr.includes('(');
		// Fast Pass
		if (!needsFullPass) this.#pipeBoundariesFastPass(expr);
		// Full Pass
		return this.#jsExpressionBoundariesFullPass(expr,"|");
	}
	
	/**
	 * Fast simple pass for pipe boundary detection.
	 * 
	 * Used for simple expressions without strings, quotes, or template literals.
	 * 
	 * @private
	 * @param {string} expr The expression string
	 * @returns {Set<number>} Set of pipe boundary positions
	 */
	#pipeBoundariesFastPass(expr){
		let positions = new Set();
		for(let i=0,l=expr.length; i<l; i++) if(expr[i]==="|" && expr[i-1]!=="|" && expr[i+1]!=="|") positions.add(i);
		return positions;
	}
	
	/**
	 * Full-pass JS-aware parser for boundary detection (using ScopeDom top-level JS checker).
	 * 
	 * Properly handles:
	 * - String literals (single and double quotes)
	 * - Template literals with nested expressions
	 * - Regular expressions
	 * - Single-line and multi-line comments
	 * - Escaped characters
	 * 
	 * For example: "`text ${`more ${`etc`} text`}` | $display.bold"
	 * 
	 * @private
	 * @param {string} expr The expression string
	 * @param {string} [specialChar='|'] The special character to detect
	 * @returns {Set<number>} Set of special character positions outside string/regex/comment regions
	 */
	#jsExpressionBoundariesFullPass(expr,specialChar="|"){
		let positions = new Set();
		let result = this.ScopeDom.execExpression.jsExpressionChecker(expr,this.#boundryCallback.bind(this,specialChar,positions));
		if(result instanceof Error) throw result;
		return positions;
	}
	
	/**
	 * Middleware for jsExpressionChecker to check for `|` boundary detection.
	 * 
	 * @param {string} specialChar The special character to detect (only `|` for now)
	 * @param {Set} positions Positions
	 * @param {Object} callbackArgs  Callback arguments as object
	 */
	#boundryCallback(specialChar,positions,{ type, char, prev, next, index, depth, state }){
		if(depth===0 && char===specialChar && state.closureCount===0 && state.bracketCount===0){
			if(char==="|" && prev!=="|" && next!=="|") positions.add(index);
			else positions.add(index);
		}
	}
	
}

/** Auto-register: prefer ScopeDom.pluginAdd, else fallback to the ScopeDomPlugins discovery object. */
let win = typeof window!=='undefined' && window;
if(win) win.ScopeDom?.pluginAdd?.(pluginPipeExp) || ((win.ScopeDomPlugins=win.ScopeDomPlugins||{}).pluginPipeExp=pluginPipeExp);

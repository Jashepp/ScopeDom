
import {
	regexMatchAll,
	textNodeType,
	nodeProto,
} from "../utils.js";
import {
	execExpression,
} from "../exec.js";
import {
	signalProxy, resolveSignal,
} from "../signal.js";
import {
	scopeBase, scopeController, scopeElementController,
} from "../scope.js";

/**
 * Element Handle - element-scoped scope tree handling.
 * 
 * The handleElements class owns all element-scoping concerns: creating/resolving
 * scopeElementControllers, element-scope aliasing (for $if:dom/$parse/$repeat swaps),
 * element-scopes resolution via extra scopes, and expression-execution bridging
 * (`instance.elementExecExp`).
 * 
 * Entry points:
 * - {@link handleElements.elementScopeCtrl} - factory for scopeElementController (the single element-scope entry)
 * - {@link handleElements.elementFindParentScopeCtrl} - find closest parent scopeElementController
 * - {@link handleElements.elementNewScopeCtrl} / {@link handleElements.elementNewIsolatedScopeCtrl} - create new ctrl
 * - {@link handleElements.elementScopeSetAlias} - alias element-scope for DOM swap
 * - {@link handleElements.elementExecExp} - execute expression on element via eCtrl
 * - {@link handleElements.getElementScopes} / {@link handleElements.resolveElementScopes} - walk element extra scopes
 * - {@link handleElements.ensureExpressionSignal} - signal for scope variable (attr-signal)
 * 
 * @class handleElements
 */
export class handleElements {
	
	/**
	 * Create a new scopeElementController for an element.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The element
	 * @param {scopeBase|object|null} [newScope] The new or existing scopeController
	 * @param {scopeController} [parentScopeCtrl] The parent scopeController
	 * @param {boolean} [insertCache=true] Insert into scopeElementController cache
	 * @returns {scopeElementController} The new scopeElementController
	 */
	static elementNewScopeCtrl(instance,element,newScope=void 0,parentScopeCtrl=instance.scopeCtrl,insertCache=true){
		if(parentScopeCtrl instanceof scopeElementController) parentScopeCtrl = parentScopeCtrl.ctrl;
		let scopeCtrl = new scopeController(newScope,parentScopeCtrl.eventTarget,parentScopeCtrl,false,instance);
		let elementScopeCtrl = new scopeElementController(element,null,scopeCtrl);
		if(insertCache) instance.cacheElementScopeCtrls.set(element,elementScopeCtrl);
		return elementScopeCtrl;
	}
	
	/**
	 * Create a new isolated scopeController for an element.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The element
	 * @param {scopeBase|object|null} [newScope] The new or existing scopeController
	 * @param {scopeController} [parentScopeCtrl] The parent scopeController
	 * @param {boolean} [insertCache=true] Insert into scopeElementController cache
	 * @returns {scopeElementController} The new scopeElementController
	 */
	static elementNewIsolatedScopeCtrl(instance,element,newScope=void 0,parentScopeCtrl=instance.scopeCtrl,insertCache=true){
		if(parentScopeCtrl instanceof scopeElementController) parentScopeCtrl = parentScopeCtrl.ctrl;
		let scopeCtrl = new scopeController(newScope,null,parentScopeCtrl,true,instance);
		let elementScopeCtrl = new scopeElementController(element,null,scopeCtrl);
		if(insertCache) instance.cacheElementScopeCtrls.set(element,elementScopeCtrl);
		return elementScopeCtrl;
	}
	
	/**
	 * This creates an alias to a different element, so any scopeElementController lookups on this new element, will return the scopeElementController for the original element.
	 * 
	 * Useful for DOM element swapping ($if:dom for example).
	 * It also aliases element extra scopes & element isolated scopes.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} toElement The new element to set alias for
	 * @param {HTMLElement} fromElement The original element to alias from
	 */
	static elementScopeSetAlias(instance,toElement,fromElement){
		// Alias element scopes: add fromElement to toElement's extra scope list (so variable resolution walks to fromElement)
		let toScopeList = instance.elementExtraScopes.get(toElement);
		if(!toScopeList) instance.elementExtraScopes.set(toElement,[fromElement]);
		else if(toScopeList.indexOf(fromElement)===-1) toScopeList.push(fromElement);
		// Propagate isolation: if fromElement is isolated, make toElement isolated too (prevents ancestor scope leakage)
		let fromIsolated = instance.elementIsolatedScopes.has(fromElement);
		let toIsolated = instance.elementIsolatedScopes.has(toElement);
		if(fromIsolated && !toIsolated) instance.elementIsolatedScopes.add(toElement);
		// Scope controller: if toElement has no controller yet, create one that delegates to fromElement's controller
		let fromScopeCtrl = instance.cacheElementScopeCtrls.get(fromElement);
		let toScopeCtrl = instance.cacheElementScopeCtrls.has(toElement);
		if(fromScopeCtrl && !toScopeCtrl){
			let eCtrl = new scopeElementController(toElement,void 0,fromScopeCtrl);
			instance.cacheElementScopeCtrls.set(toElement,eCtrl);
		}
	}
	
	/**
	 * Create or re-use scopeElementController for this element.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The element to create a scopeElementController for
	 * @param {boolean} [useCache=true] Use cached scopeElementController
	 * @param {boolean} [findParent=true] Include parent controller for scopeElementController
	 * @param {scopeBase|object|null} [newScope] Scope passed to scopeElementController
	 * @returns {scopeElementController} The new or existing scopeElementController
	 */
	static elementScopeCtrl(instance,element,useCache=true,findParent=true,newScope=null){
		if(useCache && instance.cacheElementScopeCtrls.has(element)) return instance.cacheElementScopeCtrls.get(element);
		let parentCtrl = findParent ? handleElements.elementFindParentScopeCtrl(instance,element) : null;
		if(parentCtrl && parentCtrl.element===element) return parentCtrl;
		if(!parentCtrl && findParent) parentCtrl = instance.scopeCtrl;
		let ctrl = new scopeElementController(element,newScope,parentCtrl);
		if(useCache) instance.cacheElementScopeCtrls.set(element,ctrl);
		return ctrl;
	}
	
	/**
	 * Find the closest parent scopeElementController for an element.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The element
	 * @returns {scopeElementController|null} The parent scope controller or null
	 */
	static elementFindParentScopeCtrl(instance,element){
		for(let e=element; e; e=e.parentNode){
			if(!instance.cacheConnectedNodes.has(e) && element.nodeType!==textNodeType) return;
			if(instance.cacheElementScopeCtrls.has(e)) return instance.cacheElementScopeCtrls.get(e);
		}
	}
	
	/**
	 * Execute an expression on an element via scopeElementController.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {scopeElementController} elementScopeCtrl The scopeElementController
	 * @param {string} expression The expression to execute
	 * @param {object|null} [extra=null] Extra scopes (handy for plugins)
	 * @param {object} [options] execExpression options
	 * @returns {execExpResult} execExpression result (runFn + getScopes + setScopes + proxy)
	 */
	static elementExecExp(instance,elementScopeCtrl,expression,extra=null,options={}){
		let extraScopes = extra?[extra]:[], elementScopes = handleElements.getElementScopes(instance,elementScopeCtrl.element);
		let { globalContext, documentContext, signalProxyAll } = instance.options;
		options = { __proto__:null, globalsHide:!globalContext, hideDocument:!documentContext, useSignalProxy:!!signalProxyAll, ...options };
		return elementScopeCtrl.execElementExpression(expression,extraScopes,elementScopes,options);
	}
	
	/**
	 * Get all element extra scopes for an element.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The element
	 * @param {Array<object>} [eScopes] Accumulator array (internal use)
	 * @returns {Array<object>} Array of [element, scopesArray] pairs
	 */
	static getElementScopes(instance,element,eScopes=[]){
		for(let e=element; e; e=e.parentNode){
			let isolated = instance.elementIsolatedScopes.has(e) ? e : null;
			if(instance.elementExtraScopes.has(e)) eScopes.push([e,handleElements.resolveElementScopes(instance,e,isolated)]);
			if(isolated) break;
		}
		return eScopes;
	}
	
	/**
	 * Resolve element scopes recursively (used by getElementScopes).
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} key The key/element
	 * @param {HTMLElement|null} [isolated=null] The isolated element
	 * @param {Set<HTMLElement>} [uniqueKeys] Set of unique keys to prevent recursion
	 * @param {Array<object>} [list] Internal accumulator list
	 * @returns {Array<object>} Resolved scopes list
	 */
	static resolveElementScopes(instance,key,isolated=null,uniqueKeys=new Set([key]),list=[]){
		let arr = instance.elementExtraScopes.get(key), isolatedParent = isolated?.parentNode;
		for(let i=0,l=arr.length; i<l; i++){
			let item = arr[i];
			// Item is a node/element - flatten into its own scope list
			if(item instanceof nodeProto.constructor){
				// Isolated scoping: only include items that are a child or sibling of the isolated element
				// Prevents isolated scopes from pulling in ancestor scopes unintentionally
				if(isolated){
					let isChildOrSibling = false;
					for(let e=item; e; e=e.parentNode) if(e===isolated || e===isolatedParent){ isChildOrSibling=true; break; }
					if(!isChildOrSibling) continue;
				}
				// Prevent endless recursion on circular extraScope references
				if(uniqueKeys.has(item)) continue;
				// Ignore non-scope nodes/elements in the scope list
				if(!instance.elementExtraScopes.has(item)) continue;
				uniqueKeys.add(item);
				// Tail-recursive flatten
				list = list.concat(handleElements.resolveElementScopes(instance,item,isolated,uniqueKeys));
			}
			// Item is already a non-element scope object - use directly
			else list.push(item);
		}
		return list;
	}
	
	/**
	 * Gets signal for given key/variable expression. If it doesnt exist, it creates one.
	 * Useful for making sure a variable exists, to be usable elsewhere.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {Element} element Element for elementScopeController instance
	 * @param {string} key Expression (scope variable name)
	 * @returns {object} { signal, expFn } expFn is an expression function that returns the expression's result.
	 */
	static ensureExpressionSignal(instance,element,key){
		let elementScopeCtrl = handleElements.elementScopeCtrl(instance,element);
		let { runFn:expFn } = handleElements.elementExecExp(instance,elementScopeCtrl,`${key}`,null,{ __proto__:null, run:false, useReturn:true, useSignalProxy:true, returnSignals:true });
		let signal = resolveSignal(expFn(),null,true);
		if(!signal){
			signal = instance.scopeCtrl.signalCtrl.createSignal();
			let { runFn } = handleElements.elementExecExp(instance,elementScopeCtrl,`${key}=$$signal`,null,{ __proto__:null, run:false, useReturn:true, useSignalProxy:true, returnSignals:true, argument:'$$signal' });
			let result = runFn(signal);
			if(result!==signal) signal = null;
			// if(signal) signal.changed();
		}
		signal.record();
		return { signal, expFn };
	}
	
}

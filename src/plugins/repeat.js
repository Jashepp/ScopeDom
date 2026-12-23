"use strict";
/** @typedef {import('../scopedom.js').default} ScopeDom */

/** @type {Symbol} Symbol key identifying repeat-scope elements in elementExtraScopes lists */
const symbRepeatElementScope = Symbol("pluginRepeatElementScope");

/** @type {boolean} Whether Element.prototype.moveBefore is available (modern browsers) */
const hasMoveBeforeSupport = 'moveBefore' in Element.prototype && typeof Element.prototype.moveBefore==="function";

/** @type {any} Shared scopeDom.timing reference */
let timing;
/** @type {any} Shared scopeDom.resolveSignal reference */
let resolveSignal;
/** @type {any} Shared scopeDom.setAttribute reference */
let setAttribute;

/**
 * Plugin for repeating elements based on data iteration.
 * 
 * Key features:
 * - Data iteration with automatic DOM reuse and caching
 * - Scope management with aliasing for repeated contexts
 * - Anchor node system for tracking DOM positions
 * - Signal & event-driven updates for scope and DOM changes
 * - Support for template elements and other elements
 * - Performance optimization via DOM caching with a configurable time limit
 * 
 * The `$repeat` attribute (`<template $repeat>`, a child `<template>`, `$repeat:use="element"`,
 * or `$repeat:node`) and its options:
 *   $repeat                repeat expression - the data list to iterate (default empty)
 *   $repeat:use            selector or node used as an external template/source (default null)
 *   $repeat:node           treat the host element itself as the template source (default false)
 *   $repeat:once           evaluate at most once; no reactive re-trigger (default false)
 *   $repeat:key            per-item key property name in the item scope (default $key)
 *   $repeat:item           per-item data property name in the item scope (default $item)
 *   $repeat:scope          property name whose value is merged into each item's existing scope (default null)
 *   $repeat:update-scope   scope event name that re-executes the list (default $update)
 *   $repeat:update-dom     dom event name that re-executes the list (default $update)
 *   $repeat:on-update      expression run after each rendered DOM pass (default null)
 *   $repeat:cache          DOM-cache grace period in seconds; converted to ms internally, clamped >= 0 (default 1 -> 1000 ms)
 * 
 * Four template-source modes: `<template $repeat>` (element becomes the template),
 * `<any $repeat><template>` (single child template is the source), `$repeat:use="selector-or-node"`
 * (external element/template), `$repeat:node` (the host element is the template).
 * 
 * Item-scoping helpers applied to each rendered item:
 *   $index                 zero-based index in the current list
 *   $isFirst               true for the first item
 *   $isLast                true for the last item
 *   [key] / $key           current item's key (property name = $repeat:key; default $key)
 *   [item] / $item         current item's value (property name = $repeat:item; default $item)
 *   $prevKey / $prevItem   previous item's key / value (undefined for the first)
 *   $nextKey / $nextItem   next item's key / value (undefined for the last)
 * 
 * @class pluginRepeat
 */
export class pluginRepeat {
	
	/** @returns {string} The name of the plugin */
	get name(){ return 'repeat'; }
	static get name(){ return 'repeat'; }
	
	/** @type {ScopeDom} ScopeDom class */
	ScopeDom;
	/** @type {ScopeDom} ScopeDom instance */
	instance;
	/** @type {WeakMap<HTMLElement, Set<Function>>} Per-element event removal callbacks */
	#eventMap;
	/** @type {WeakMap<HTMLElement, object>} Per-element repeat state */
	#stateMap;
	/** @type {WeakMap<HTMLElement, Function>} Per-element post-disconnect callback */
	#afterElementDC;
	
	/**
	 * Initializes the pluginRepeat instance, captures shared references from ScopeDom, and sets up
	 * per-element tracking maps for events, state, and post-disconnect callbacks.
	 * 
	 * @param {object} ScopeDom The ScopeDom class reference
	 * @param {object} instance The ScopeDom instance
	 */
	constructor(ScopeDom,instance){
		this.ScopeDom = ScopeDom;
		this.instance = instance;
		this.isElementLoaded = instance.isElementLoaded.bind(instance);
		this.#eventMap = new WeakMap();
		this.#stateMap = new WeakMap();
		this.#afterElementDC = new WeakMap();
		timing = ScopeDom.timing;
		resolveSignal = ScopeDom.resolveSignal;
		setAttribute = ScopeDom.setAttribute;
	}
	
	/**
	 * Called when the plugin is connected to an element.
	 * Sets up repeat logic based on repeat attribute presence and interaction with pluginIf.
	 * 
	 * @param {Object} plugInfo Information about the plugin connection
	 * @param {HTMLElement} plugInfo.element The element being connected (may be a template)
	 * @param {Map<string, Object>} plugInfo.attribs Parsed ScopeDom attributes of the element
	 */
	onConnect(plugInfo){
		let { element, attribs } = plugInfo;
		if(!element.isConnected) return;
		let repeatAttribute, ifAttrib;
		if(attribs?.size>0) for(let [attribName,attrib] of attribs){
			let { nameParts, nameKey, isDefault } = attrib;
			if(nameKey==='repeat') repeatAttribute = attrib;
			if(nameKey==='if') ifAttrib = attrib;
		}
		if(repeatAttribute && ifAttrib) return; // pluginIf will move repeat into child template
		if(repeatAttribute && this.#configureRepeat(plugInfo,repeatAttribute)) return;
		if(this.#stateMap.has(element)) this.#reconfigureRepeat(element);
	}
	
	/**
	 * Called when the plugin disconnects from an element.
	 * Cleans up event listeners, signal observers, and removes DOM elements.
	 * 
	 * @param {Object} plugInfo Information about the plugin connection, contains `element`
	 * @param {HTMLElement} plugInfo.element The element being disconnected
	 */
	onDisconnect(plugInfo){
		let { element } = plugInfo;
		// Element Swap - If element is being swapped, defer cleanup
		if(this.#afterElementDC.has(element)){
			let cb = this.#afterElementDC.get(element);
			this.#afterElementDC.delete(element);
			Promise.resolve().then(cb);
			return;
		}
		// Get State - Retrieve the repeat state for this element
		let state = this.#stateMap.get(element);
		if(!state || !state.ready) return;
		let { signalObs, anchorStart, anchorEnd, elementAnchor, mainTemplate } = state;
		// Skip cleanup if anchors are already properly connected, or element anchor is disconnected without anchors
		if((elementAnchor?.isConnected && !anchorStart && !anchorEnd) || (elementAnchor?.isConnected && anchorStart?.isConnected && anchorEnd?.isConnected)) return; // Eg, if moved
		// Cleanup - Perform async cleanup when anchors are disconnected
		Promise.resolve().then(()=>{
			// Mark as disconnected if any anchor is not connected
			if(!elementAnchor?.isConnected || (anchorStart && !anchorStart?.isConnected) || (anchorEnd && !anchorEnd?.isConnected)) state.connected=false;
			if(state.connected) return;
			// Remove event listeners - for elementAnchor
			if(this.#eventMap.has(elementAnchor)){
				let set = this.#eventMap.get(elementAnchor);
				for(let removeEvent of set) removeEvent();
				this.#eventMap.delete(elementAnchor);
			}
			// Cleanup signalObserver
			if(signalObs){ signalObs.clear(); state.signalObs=null; }
			// Remove State
			if(this.#stateMap.has(mainTemplate)) this.#stateMap.delete(mainTemplate);
			if(this.#stateMap.has(elementAnchor)) this.#stateMap.delete(elementAnchor);
			if(this.#stateMap.has(anchorStart)) this.#stateMap.delete(anchorStart);
			if(this.#stateMap.has(anchorEnd)) this.#stateMap.delete(anchorEnd);
			// Remove DOM Elements
			let { domArr, anchorArr } = state;
			if(anchorArr?.length>0) for(let i=0,l=anchorArr.length; i<l; i++) anchorArr[i].parentNode?.removeChild(anchorArr[i]);
			if(domArr?.length>0) for(let i=0,l=domArr.length; i<l; i++) domArr[i].parentNode?.removeChild(domArr[i]);
			// Cleanup
			state.itemsArr = state.domArr = state.anchorArr = null;
		});
	}
	
	/**
	 * Reconfigures repeat when anchors are reconnected.
	 * Re-registers event listeners and triggers execution.
	 * 
	 * @private
	 * @param {HTMLElement} stateKey The anchor element whose state needs re-setup
	 */
	#reconfigureRepeat(stateKey){
		let { instance } = this;
		let state = this.#stateMap.get(stateKey);
		if(!state) return;
		let { options:{ updateScopeEventOption, updateDomEventOption }, element, scopeCtrl, anchorStart, anchorEnd, elementAnchor, connected:wasConnected } = state;
		if(!state.ready) return;
		let isConnected = anchorStart?.isConnected && anchorEnd?.isConnected && elementAnchor?.isConnected;
		if(wasConnected && isConnected) return;
		state.connected = isConnected;
		if(!isConnected) return;
		// Register Events
		if(!this.#eventMap.has(elementAnchor)){
			if(updateScopeEventOption?.length>0) this.#registerEventRemoval(elementAnchor,scopeCtrl.ctrl.$on(updateScopeEventOption,state.triggerExec,{ __proto__:null, capture:false, passive:true },true));
			if(updateDomEventOption?.length>0) this.#registerEventRemoval(elementAnchor,scopeCtrl.$onDom(updateDomEventOption,state.triggerExec,{ __proto__:null, capture:true, passive:true },true));
		}
		// Run Expressions
		state.triggerExec();
	}
	
	/**
	 * Configures the repeat directive on an element.
	 * 
	 * This is the core method that handles template creation, anchor setup,
	 * option parsing, and state initialization for the repeat functionality.
	 * 
	 * @private
	 * @param {Object} plugInfo The plugin connection info
	 * @param {Object} attrib The repeat attribute info
	 * @returns {boolean|undefined} true on successful setup or when setup is deferred to onReady/onElementLoaded;
	 *   undefined when configuration is aborted (re-forwards to #reconfigureRepeat, or the template has no content)
	 */
	#configureRepeat(plugInfo,attrib){
		let { ScopeDom, instance, isElementLoaded } = this, { parseAttributes, handleElements } = this.ScopeDom;
		let { element, elementScopeCtrl, attribs } = plugInfo;
		let { isDefault, attribute, nameKey, nameParts, value } = attrib;
		// Re-use State - If state already exists, re-setup instead
		if(this.#stateMap.has(element)) return this.#reconfigureRepeat(element);
		// Need element to be fully loaded - Defer setup if element not ready
		if(!isElementLoaded(element)){ instance.onElementLoaded(element,this.#configureRepeat.bind(this,plugInfo,attrib)); return true; }
		// Fallback value if null
		if(value===null) value = parseAttributes.elementAttribFallbackOptionValue(instance,attrib,['once','node']);
		// Options - Parse all repeat options
		let attribOptions = parseAttributes.elementAttribOptionsWithDefaults(instance,element,attrib);
		let onlyOnceOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'once',{ default:false, emptyTrue:true, runExp:true }).value; // $repeat:once
		let updateScopeEventOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'update scope',{ default:'$update', emptyTrue:false, runExp:true }).value; // $repeat:update-scope='event', $emit('event')
		let updateDomEventOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'update dom',{ default:'$update', emptyTrue:false, runExp:true }).value; // $repeat:update-dom='event', $emitDom('event')
		let keyNameOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'key',{ default:'$key', emptyTrue:false, runExp:false }).value; // $repeat:key="$key"
		let itemNameOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'item',{ default:'$item', emptyTrue:false, runExp:false }).value; // $repeat:item="$item"
		let scopeNameOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'scope',{ default:null, emptyTrue:false, runExp:false }).value; // $repeat:scope="$repeat1"
		let useElementOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'use',{ default:null, emptyTrue:false, runExp:true });
		let includeNodeOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'node',{ default:false, emptyTrue:true, runExp:true }).value;
		let onUpdateEventOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'on update',{ default:null, emptyTrue:false, runExp:false }).value; // $repeat:on-update
		let cacheListOption = parseAttributes.elementAttribParseOption(instance,element,attribOptions,'cache',{ default:1, emptyTrue:false, runExp:true }).value;
		cacheListOption = parseFloat(cacheListOption)*1000; if(cacheListOption+''==='NaN' || cacheListOption<0) cacheListOption = 0;
		// New State
		let mainTemplate, fromElement, fromElementAnchor, fromElementConnected, elementChildren, anchorStart, anchorEnd, createAnchorAfter, elementAnchor=element;
		let state = { __proto__:null,
			signalCtrl: elementScopeCtrl.ctrl.signalCtrl, signalObs:null,
			options:{ __proto__:null, onlyOnceOption, keyNameOption, itemNameOption, scopeNameOption, updateScopeEventOption, updateDomEventOption, onUpdateEventOption, cacheListOption },
			mainTemplate:null, anchorStart:null, anchorEnd:null, elementAnchor, element, scopeCtrl:elementScopeCtrl, domCache:new WeakMap(),
			exec:null, connected:true, ready:false, itemsArr:null, domArr:null, anchorArr:null, triggerExec:null, onUpdateExec:null, updateIndex:0,
		};
		// Prepare the trigger execution function
		let triggerExec = state.triggerExec = this.#runExpressions.bind(this,plugInfo,state,value);
		// Create end anchor comment
		let commentEnd = document.createComment(` Repeat-End-Anchor ${instance.dev?value:''} `);
		// <any $repeat:use="element"> Handle use attribute pointing to external element
		if(useElementOption.attribOption){
			let needsResolving = (useElementOption.execResult instanceof Error || useElementOption.value===null || (typeof useElementOption.value==="string" && useElementOption.value.length>0));
			useElementOption = resolveSignal(useElementOption.value);
			// Handle string selector
			if(needsResolving){
				if(typeof useElementOption==="string") useElementOption = element.ownerDocument.querySelector(useElementOption);
				// Defer if main element not loaded
				if(!(useElementOption instanceof Node) && !isElementLoaded(instance.mainElement)){
					instance.onElementLoaded(instance.mainElement,this.#configureRepeat.bind(this,plugInfo,attrib)); return true;
				}
			}
			if(!(useElementOption instanceof Node)) console.warn("pluginRepeat: repeat:use missing element,",element);
			// Defer if use element not loaded
			if(useElementOption && !isElementLoaded(useElementOption)){
				instance.onElementLoaded(useElementOption,this.#configureRepeat.bind(this,plugInfo,attrib)); return true;
			}
			// Prevent self-referencing use element
			if(useElementOption.nodeName!=='TEMPLATE') for(let e=useElementOption; e; e=e?.parentNode) if(e===element){ useElementOption=null; break; }
			if(useElementOption){
				if(useElementOption.nodeName==='TEMPLATE') mainTemplate = useElementOption;
				else {
					// Insert from-anchor and mark element for template creation
					useElementOption.parentNode.insertBefore(fromElementAnchor=document.createComment(` Repeat-From-Anchor `),useElementOption);
					fromElement = useElementOption;
				}
				element.appendChild(anchorEnd=commentEnd);
			}
		}
		// <template $repeat> Template element as repeat source
		if(!mainTemplate && !fromElement && element.nodeName==='TEMPLATE'){
			mainTemplate = element;
			createAnchorAfter = element;
		}
		// <any $repeat><template> Child template element
		if(!mainTemplate && !fromElement && element.childElementCount===1 && element.children[0]?.nodeName==='TEMPLATE'){
			mainTemplate = element.children[0];
			element.appendChild(anchorEnd=commentEnd);
		}
		// <any $repeat $repeat:node> Include node option
		if(!mainTemplate && !fromElement && includeNodeOption){
			fromElement = element;
			createAnchorAfter = element;
		}
		// <any $repeat> Default case - clone children
		if(!mainTemplate && !fromElement && !includeNodeOption){
			fromElement = element;
			// Clone children to document fragment
			elementChildren = document.createDocumentFragment();
			for(let e of Array.from(element.childNodes)) elementChildren.appendChild(e);
			element.appendChild(anchorEnd=commentEnd);
		}
		// Create Anchors - Insert anchor comments into DOM
		if(createAnchorAfter){
			element.parentNode.insertBefore(anchorEnd=commentEnd,element.nextSibling);
		}
		// Create start anchor if not already created
		if(anchorEnd && !anchorStart){
			anchorEnd.parentNode.insertBefore(anchorStart=document.createComment(` Repeat-Start-Anchor ${instance.dev?value:''} `),anchorEnd);
		}
		// Remove fromElement & Create template if ready
		if(!mainTemplate && fromElement && !elementChildren){
			fromElementConnected = fromElement.isConnected;
			fromElement.remove();
			if(!fromElementConnected) this.#createTemplateFromElement(state,{ __proto__:null, fromElement, fromElementAnchor, includeNodeOption, attribute, attribOptions });
			mainTemplate = state.mainTemplate;
		}
		// Finalize State
		if(mainTemplate && !(mainTemplate.content?.childNodes?.length>0)){ console.warn("pluginRepeat: template has no content"); return; }
		if(mainTemplate) state.mainTemplate = mainTemplate;
		state.anchorStart = anchorStart;
		state.anchorEnd = anchorEnd;
		this.#stateMap.set(anchorStart,state);
		this.#stateMap.set(anchorEnd,state);
		// Continue when ready
		function finishSetupPluginRepeat(){
			// Complete template setup if deferred
			if(!mainTemplate && fromElement && fromElementConnected){
				this.#createTemplateFromElement(state,{ __proto__:null, fromElement, includeNodeOption, fromElementAnchor, attribute, attribOptions });
				mainTemplate = state.mainTemplate;
				if(!fromElement.isConnected) elementAnchor = state.elementAnchor = mainTemplate;
			}
			// Create template from cloned children
			else if(!mainTemplate && elementChildren){
				mainTemplate = state.mainTemplate = document.createElement('template');
				mainTemplate.content.appendChild(elementChildren);
				anchorStart.parentNode.insertBefore(mainTemplate,anchorStart);
			}
			// Additional Anchors
			if(!elementAnchor?.isConnected && mainTemplate?.isConnected) elementAnchor = mainTemplate;
			if(mainTemplate.parentNode===element) this.#stateMap.set(mainTemplate,state);
			// Fallback elementAnchor - Use anchorStart as fallback
			if(useElementOption===mainTemplate || mainTemplate.parentNode!==anchorStart.parentNode) elementAnchor = anchorStart;
			// Set up scope aliasing
			if(elementAnchor!==element) handleElements.elementScopeSetAlias(instance,elementAnchor,element,true);
			// Mark state as ready
			state.ready = true;
			state.elementAnchor = elementAnchor;
			this.#stateMap.set(elementAnchor,state);
			state.scopeCtrl = handleElements.elementScopeCtrl(instance,elementAnchor);
			// Check Connected - Verify anchor connectivity
			if(!anchorStart.isConnected || !anchorEnd.isConnected || !elementAnchor.isConnected){ state.connected=false; }
			if(state.connected){
				// Add $repeat() to element & element context
				state.scopeCtrl.execContext.$repeat = elementAnchor.$repeat = triggerExec;
				// Register Events
				if(updateScopeEventOption?.length>0) this.#registerEventRemoval(elementAnchor,state.scopeCtrl.ctrl.$on(updateScopeEventOption,triggerExec,{ __proto__:null, capture:false, passive:true },true));
				if(updateDomEventOption?.length>0) this.#registerEventRemoval(elementAnchor,state.scopeCtrl.$onDom(updateDomEventOption,triggerExec,{ __proto__:null, capture:true, passive:true },true));
			}
			// Execute initial expressions
			this.#runExpressions(plugInfo,state,value);
		};
		// Schedule setup completion
		if(fromElement && fromElementConnected) this.#afterElementDC.set(fromElement,finishSetupPluginRepeat.bind(this));
		else instance.onReady(finishSetupPluginRepeat.bind(this),false);
		return true;
	}
	
	/**
	 * Creates a template from a source element when the original element is removed.
	 * Clones the element, creates a new template, and transfers attributes.
	 * 
	 * @private
	 * @param {Object} state The repeat state object
	 * @param {Object} options Template creation options
	 * @param {HTMLElement} options.fromElement The source element to clone
	 * @param {boolean} options.includeNodeOption Include the node itself in the template
	 * @param {Comment} options.fromElementAnchor The anchor comment to position the element
	 * @param {Object} options.attribute The repeat attribute object
	 * @param {Map} options.attribOptions Parsed attribute options
	 */
	#createTemplateFromElement(state,{ __proto__=null, fromElement, includeNodeOption, fromElementAnchor=null, attribute, attribOptions }){
		let { mainTemplate, anchorStart } = state;
		if(mainTemplate || !fromElement) return;
		this.#stateMap.delete(fromElement);
		let newElement = fromElement.cloneNode(true);
		if(fromElementAnchor){
			fromElementAnchor.parentNode.insertBefore(fromElement,fromElementAnchor);
			fromElementAnchor.remove();
		}
		anchorStart.parentNode.insertBefore(document.createComment(` Repeat-Use ${this.instance.dev?(newElement.cloneNode(false).outerHTML||'Node: '+newElement.textContent):''} `),anchorStart);
		mainTemplate = state.mainTemplate = document.createElement('template');
		this.#stateMap.set(mainTemplate,state);
		if(includeNodeOption) mainTemplate.content.appendChild(newElement);
		else for(let e of Array.from(newElement.childNodes)) mainTemplate.content.appendChild(e);
		if(includeNodeOption){
			setAttribute(mainTemplate,attribute,newElement.getAttribute(attribute)||'');
			newElement.removeAttribute(attribute);
			for(let [n,opt] of attribOptions) if(opt.attribute && !opt.isDefault){
				if(!mainTemplate.hasAttribute(opt.attribute)) setAttribute(mainTemplate,opt.attribute,opt.value||'');
				newElement.removeAttribute(opt.attribute);
			}
			if(newElement.id?.length>0){
				mainTemplate.id = newElement.id;
				newElement.removeAttribute('id');
			}
		}
		anchorStart.parentNode.insertBefore(mainTemplate,anchorStart);
	}
	
	/**
	 * Registers an event removal callback for an element.
	 * Adds the callback to the event map for cleanup later.
	 * 
	 * @private
	 * @param {HTMLElement} element The element to register the event for
	 * @param {Function} removeEvent The event removal callback
	 */
	#registerEventRemoval(element,removeEvent){
		if(!this.#eventMap.has(element)) this.#eventMap.set(element,new Set());
		this.#eventMap.get(element).add(removeEvent);
	}
	
	/**
	 * Executes an expression and returns an execution object.
	 * Optionally wraps the execution function with signal observation.
	 * 
	 * @private
	 * @param {Object} plugInfo The plugin connection info
	 * @param {string} exp The expression to execute
	 * @param {boolean} useReturn Use the return value
	 * @param {Object} extra Extra data to merge into the scope
	 * @param {Object} signalObs Optional signal observer to wrap the execution
	 * @returns {Object|null} The execution object or null if expression is empty
	 */
	#executeExpression(plugInfo,exp,useReturn=true,extra=null,signalObs=null){
		if(!(exp?.length>0)) return null;
		let { instance } = this, { handleElements } = this.ScopeDom;
		let exec = handleElements.elementExecExp(instance,plugInfo.elementScopeCtrl,exp,{ __proto__:null, $expression:exp, ...extra },{ silentHas:true, useReturn, run:false });
		if(signalObs) exec.runFn = signalObs.wrapRecorder(exec.runFn);
		return exec;
	}
	
	/**
	 * Runs expressions for the repeat directive, handling signal observation,
	 * expression execution, and triggering DOM updates.
	 * 
	 * @private
	 * @param {Object} plugInfo The plugin connection info
	 * @param {Object} state The repeat state object
	 * @param {string} exp The expression to execute
	 */
	#runExpressions(plugInfo,state,exp){
		let { instance } = this;
		let { signalObs, options, mainTemplate, elementAnchor, anchorStart, anchorEnd, exec, connected, ready, updateIndex } = state;
		let { onlyOnceOption, onUpdateEventOption } = options;
		// Early exit if not ready or not connected
		if(!ready || !connected) return;
		// Early exit if only-once mode
		if(onlyOnceOption && exec) return;
		// Check that anchors are still in the same parent
		if(anchorStart.parentNode!==anchorEnd.parentNode){ console.warn("pluginRepeat: Repeat Anchors have been modified, cannot run expressions.",{ mainTemplate, elementAnchor, anchorStart, anchorEnd, exp }); return; }
		// Only run if anchors are connected
		if(!anchorStart.isConnected || !anchorEnd.isConnected || !elementAnchor.isConnected) return;
		// Build Exec for On Update - Prepare the on-update callback if configured
		if(onUpdateEventOption?.length>0 && !state.onUpdateExec) state.onUpdateExec = this.#executeExpression(plugInfo,onUpdateEventOption,false,null);
		// Setup signalObserver - Re-trigger expressions when signals change
		if(!signalObs){
			let self=this; signalObs = state.signalObs = (signalObs || state.signalCtrl.createObserver());
			signalObs.addListener(function pluginRepeat_signalObserver(){
				let updateIndex = state.updateIndex;
				timing.onceAnimation(state,signalObs,function pluginRepeat_signalObserver_RAF(){
					// Only run expressions if updateIndex is still the same
					if(state.updateIndex!==updateIndex) return;
					signalObs.clearSignals();
					self.#runExpressions(plugInfo,state,exp);
				});
			});
		}
		// Get Items - Prepare the expression execution if not already done
		if(!exec) state.exec = exec = this.#executeExpression(plugInfo,exp,true,null,signalObs);
		let execResult = exec.runFn();
		// Resolve any signal references in the result
		execResult = resolveSignal(execResult);
		// Handle fallback when Promise on first update
		if(state.itemsArr===null && execResult instanceof Promise){
			this.#handleRepeatDOM(plugInfo,state,updateIndex,[]);
			updateIndex = state.updateIndex;
		}
		// Handle Result - If Promise, defer DOM handling to when it resolves; otherwise handle immediately
		if(execResult instanceof Promise) timing.promiseToRAF(execResult,this.#handleRepeatDOM.bind(this,plugInfo,state,updateIndex));
		else this.#handleRepeatDOM(plugInfo,state,updateIndex,execResult);
	}
	
	/**
	 * Handles DOM rendering for repeat directives.
	 * 
	 * Detects matching items from previous renderings (via object identity or key matching),
	 * reuses or creates DOM nodes for each item, sets up per-item scope bindings, and performs
	 * efficient DOM patching via Element.prototype.moveBefore (modern browsers) or
	 * insertBefore fallback with DocumentFragment buffering. Old DOM nodes for unreferenced items are removed.
	 * 
	 * @private
	 * @param {Object} plugInfo The plugin connection info (contains element, attribs, etc.)
	 * @param {Object} state The repeat state object (contains anchor, templates, cache, etc.)
	 * @param {number} callUpdateIndex The update index; stale calls beyond current updateIndex are ignored
	 * @param {any} execResult The expression result to iterate over for DOM rendering
	 */
	#handleRepeatDOM(plugInfo,state,callUpdateIndex,execResult){
		let { instance } = this, { handleElements } = this.ScopeDom;
		let { element } = plugInfo;
		let { options, mainTemplate, elementAnchor, anchorStart, anchorEnd, itemsArr:oldItemsArr, domArr:oldDomArr, anchorArr:oldAnchorArr, domCache, updateIndex } = state;
		let { keyNameOption, itemNameOption, scopeNameOption, cacheListOption:cacheLimit } = options;
		// Ignore old calls
		if(updateIndex>callUpdateIndex) return;
		state.updateIndex++;
		// Update state: Store the result in both element and anchor for external access
		element.$repeatResult = elementAnchor.$repeatResult = execResult;
		// Resolve signal references in the result
		execResult = resolveSignal(execResult);
		// Convert list into entries [[key,value],...]: Normalize various data types (Map, Set, Array, iterable) to entries
		let itemsArr = [], domArr = [], anchorArr = [], isArr=false;
		if(execResult instanceof Map){ itemsArr=Object.entries(execResult); }
		else if(execResult instanceof Set){ itemsArr=Object.entries(Array.from(execResult)); isArr=true; }
		else if(execResult instanceof Array){ itemsArr=Object.entries(execResult); isArr=true; }
		else if(Symbol.iterator in Object(execResult)){ itemsArr=Object.entries(Array.from(execResult)); isArr=true; }
		else if(Object(execResult)===execResult){ itemsArr=Object.entries(execResult); }
		else { execResult=[]; itemsArr=[]; isArr=true; }
		// TODO: option to specify function (or strings? key-, item.name+) to sort itemsArr
		// TODO: async iterable - use $emitDomUpdate when promise items are resolved
		// DOM Matching - try to reuse existing DOM nodes for items whose identity hasn't changed
		// Matching is by object reference === (primary), then by key if array mode
		// Nodes are only reused if not already assigned to another index
		if(!oldItemsArr) oldItemsArr=[]; if(!oldDomArr) oldDomArr=[]; if(!oldAnchorArr) oldAnchorArr=[];
		for(let i=0,l=itemsArr.length; i<l; i++){
			let [key,item] = itemsArr[i];
			let [oldKey,oldItem] = oldItemsArr[i]||[];
			// Direct position match: if item at same index didn't change, reuse without search
			if(oldKey!==void 0 && (isArr || oldKey===key) && oldItem===item){
				domArr[i] = oldDomArr[i];
				anchorArr[i] = oldAnchorArr[i];
				continue;
			}
			// Fall back to searching the full old items array for a matching item (handles reordering)
			if(oldKey!==void 0) for(let j=0,k=oldItemsArr.length; j<k; j++){
				let [oKey,oItem] = oldItemsArr[j];
				// Ensure both key match (or isArr mode) and object reference ===, and node/anchor are unclaimed
				if((isArr || oKey===key) && oItem===item && domArr.indexOf(oldDomArr[j])===-1 && anchorArr.indexOf(oldAnchorArr[j])===-1){
					domArr[i] = oldDomArr[j];
					anchorArr[i] = oldAnchorArr[j];
					break;
				}
			}
		}
		// DOM Cache - set up time-based DOM reuse to avoid re-cloning template content
		// Caching is keyed by item reference (WeakMap) with Date.now()-based expiration
		let usableDOMCache = new Map();
		if(cacheLimit>0 && oldItemsArr.length===oldAnchorArr.length){
			// Build a map of currently-existing DOM nodes grouped by their current item index
			// Walk from anchorStart to anchorEnd, collecting sibling nodes and assigning them to the nearest anchor
			let currentDomNodes = [];
			if(oldAnchorArr.length>0) for(let e=anchorStart.nextSibling, i=null; e && e!==anchorEnd; e=e.nextSibling){
				let oai = oldAnchorArr.indexOf(e);
				if(oai!==-1){ i=oai; continue; }
				if(i!==null){
					if(!currentDomNodes[i]) currentDomNodes[i] = [];
					currentDomNodes[i].push(e);
				}
			}
			// Store the current DOM nodes in the WeakMap cache for future re-use
			let now = Date.now(), itemDomCache = domCache.get(execResult), skipItems = [];
			if(currentDomNodes.length===oldItemsArr.length){
				if(!itemDomCache) domCache.set(execResult,itemDomCache=new WeakMap());
				for(let i=0,l=currentDomNodes.length; i<l; i++){
					let [key,item] = oldItemsArr[i];
					// Skip non-object items and items already tracked in this batch (avoids stale cache entries)
					if(skipItems.indexOf(item)!==-1 || Object(item)!==item) continue;
					let nodes = currentDomNodes[i];
					if(!usableDOMCache.has(item)){
						itemDomCache.set(item,[now,nodes]);
						usableDOMCache.set(item,nodes);
					} else {
						// Duplicate item in array: remove from cache - future renders can't safely reuse it
						skipItems.push(item);
						itemDomCache.delete(item);
						usableDOMCache.delete(item);
					}
				}
			}
			// For each item in the new render list, check if cached DOM is available and still within expiry window
			if(itemDomCache) for(let i=0,l=itemsArr.length; i<l; i++){
				let [key,item] = itemsArr[i];
				if(!usableDOMCache.has(item)){
					if(itemDomCache.has(item)){
						let [ts,nodes] = itemDomCache.get(item);
						if(now-ts<=cacheLimit) usableDOMCache.set(item,nodes); // Still valid - reuse
						else itemDomCache.delete(item); // Expired - remove
					}
				}
			}
		}
		// Prepare scope data and expected DOM structure for rendering
		let eScopes = instance.elementExtraScopes;
		let expectedDOM = new Set();
		let usedNodes = new Set(), usedAnchors = new Set();
		for(let i=0,l=itemsArr.length; i<l; i++){
			let [key,item] = itemsArr[i];
			// Reuse cached DOM nodes if available, otherwise fall back to old DOM or clone
			let nodes = usableDOMCache.get(item);
			if(!nodes || nodes.length===0) nodes = domArr[i];
			let anchor = anchorArr[i];
			// Only use nodes & anchors once (prevent double-assignment on duplicate items)
			if(nodes && usedNodes.has(nodes)) nodes = null;
			if(anchor && usedAnchors.has(anchor)) anchor = null;
			// If no reusable node set, clone fresh from template (cloneNode, NOT importNode)
			if(!nodes || nodes.length===0){
				nodes = Array.from(mainTemplate.content.cloneNode(true).childNodes);
				// Alias cloned node scopes to the elementAnchor so they resolve variables correctly
				if(anchorStart.parentNode!==elementAnchor) for(let e of nodes) handleElements.elementScopeSetAlias(instance,e,elementAnchor);
			}
			domArr[i] = nodes;
			// Anchor comment node: unique data per item, dev mode includes key info for debugging
			let anchorData = ` Repeat-Item-Anchor ${instance.dev?(isArr?'Index '+key:'Key '+key):''} `;
			if(!anchor) anchor = document.createComment(anchorData);
			else if(anchor.data!==anchorData) anchor.data = anchorData; // Update existing anchor text
			anchorArr[i] = anchor;
			// Mark as used
			usedNodes.add(nodes);
			usedAnchors.add(anchor);
			// Build local item scope: $index, $isFirst, $isLast, $key, $item, $prevKey, $nextKey, $prevItem, $nextItem
			let [$prevKey,$prevItem] = itemsArr[i-1]||[], [$nextKey,$nextItem] = itemsArr[i+1]||[];
			let scope = { __proto__:null, $index:i, $isFirst:i===0, $isLast:i===l-1, [keyNameOption]:key, [itemNameOption]:item, $prevKey, $prevItem, $nextKey, $nextItem };
			scope[symbRepeatElementScope] = elementAnchor;
			anchor[symbRepeatElementScope] = elementAnchor; // Tags anchor for scope resolution
			// Apply scope to anchor + cloned nodes via elementExtraScopes
			// Anchor gets the full scope; node elements get only an alias to the anchor's scope
			for(let e of [anchor,...nodes]){
				let scopesArr = eScopes.get(e)||[], scopeIndex = -1;
				for(let i=0,l=scopesArr.length; i<l; i++){
					let s = scopesArr[i];
					// Only match repeat-element-scope-tagged entries
					if(s[symbRepeatElementScope]!==elementAnchor) continue;
					if(e===anchor){
						if(scope[scopeNameOption] && s[scopeNameOption]) Object.assign(s[scopeNameOption],scope[scopeNameOption]);
						else Object.assign(s,scope); // Merge scope into existing entries; keep refs intact
					}
					else scopesArr[i] = anchor; // Node aliases to its anchor's scope (single point of truth)
					scopeIndex = i;
					break;
				}
				// If no existing repeat-scope entry, add this scope at the front
				if(scopeIndex===-1){ scopesArr.unshift(scope); scopeIndex=0; }
				// Maintain elementAnchor ordering: remove from old position, insert right after scopeIndex
				if(elementAnchor!==e.parentNode){
					let eaIndex = scopesArr.length>1 ? scopesArr.indexOf(elementAnchor) : -1;
					if(eaIndex!==-1 && eaIndex!==scopeIndex+1){ scopesArr.splice(eaIndex,1); eaIndex=-1; }
					// Ensure anchor sits right after scope
					if(eaIndex===-1) scopesArr.splice(scopeIndex+1,0,elementAnchor);
				}
				// Save element scopes array
				if(!eScopes.has(e)) eScopes.set(e,scopesArr);
			}
			// Track expected DOM (anchor + nodes) for reconciliation
			expectedDOM.add(anchor);
			for(let e of nodes) expectedDOM.add(e);
		}
		// Reconcile current live DOM with expected DOM: insert, move, remove
		// This "quick-morph" walks expected to found and moves/buffers DOM nodes into the right positions
		let expectedArr = Array.from(expectedDOM), foundDOM = new Set();
		// Collect currently existing DOM nodes between the anchor pair as a Set for fast lookup
		for(let e=anchorStart.nextSibling; e && e!==anchorEnd; e=e.nextSibling) foundDOM.add(e);
		let foundArr = Array.from(foundDOM), fIndex = 0, tmpFragment = document.createDocumentFragment();
		// Walk expected DOM left-to-right, reconciling each expected node with current live nodes
		for(let i=0,l=expectedArr.length; i<l; i++){
			let expected = expectedArr[i];
			let found = foundArr[fIndex];
			// If next live node exists but isn't the one we expect, find where expected actually is
			if(found && found!==expected){
				let foundAt = foundArr.indexOf(expected);
				if(foundAt>fIndex){
					let oldFI = fIndex;
					found = foundArr[fIndex=foundAt];
					// Remove intermediate DOM nodes that have shifted past this index and are no longer needed
					for(let j=oldFI; j<fIndex; j++){
						if(!hasMoveBeforeSupport || !expectedDOM.has(foundArr[j])){
							foundArr[j].parentNode?.removeChild(foundArr[j]);
						}
					}
				}
			}
			// If current live node is not the expected one and isn't in expected set, remove it (stale DOM)
			if(found && found!==expected){
				if(!hasMoveBeforeSupport || !expectedDOM.has(found)) found.parentNode?.removeChild(found);
				fIndex++;
			}
			// Live node matches expected: flush any buffered nodes before inserting
			if(found===expected){
				if(tmpFragment.childNodes.length>0){
					found.parentNode.insertBefore(tmpFragment,found);
					tmpFragment = document.createDocumentFragment();
				}
				fIndex++;
			}
			// Live node doesn't match and can't be moved here: buffer it for later insertion
			else if(!hasMoveBeforeSupport || !expected.isConnected) tmpFragment.appendChild(expected);
		}
		// Remove any remaining live nodes after fIndex that aren't in the expected set (stale overflow)
		if(fIndex<foundArr.length){
			for(let i=fIndex,l=foundArr.length; i<l; i++){
				if(!hasMoveBeforeSupport || !expectedDOM.has(foundArr[i])){
					foundArr[i].parentNode?.removeChild(foundArr[i]);
				}
			}
		}
		// Flush buffered nodes to the end
		if(tmpFragment.childNodes.length>0) anchorEnd.parentNode.insertBefore(tmpFragment,anchorEnd);
		// Final reorder pass using moveBefore (modern browsers only) - works right-to-left for correct positioning
		if(hasMoveBeforeSupport){
			for(let i=expectedArr.length-1; i>=0; i--){
				let expected = expectedArr[i], after = expectedArr[i+1] || anchorEnd;
				if(expected.parentNode!==anchorEnd.parentNode || expected.nextSibling!==after){
					if(!expected.isConnected) anchorEnd.parentNode.insertBefore(expected,after);
					else anchorEnd.parentNode.moveBefore(expected,after);
				}
			}
		}
		// Update state
		state.itemsArr=itemsArr; state.domArr=domArr; state.anchorArr=anchorArr;
		element.$updated = elementAnchor.$updated = true;
		// On Update Event
		if(state.onUpdateExec) state.onUpdateExec.runFn();
	}
	
}

/** Auto-register: prefer ScopeDom.pluginAdd, else fallback to the ScopeDomPlugins discovery object. */
let win = typeof window!=='undefined' && window;
if(win) win.ScopeDom?.pluginAdd?.(pluginRepeat) || ((win.ScopeDomPlugins=win.ScopeDomPlugins||{}).pluginRepeat=pluginRepeat);

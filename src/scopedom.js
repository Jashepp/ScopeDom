
import {
	noopFn, noopAsyncFn, setUnion, disposeSymbol, isPromise, originalDefer,
	microtaskCache, mtCacheGetDefinedProperty, mtCacheDefineProperty, mtCacheGetPrototypeOf, mtCacheSetPrototypeOf,
	regexMatchAll, regexExec, regexTest, regexMatchAllFirstGroup,
	elementNodeType, commentNodeType, textNodeType,
	getPrototypeOf, getOwnPropertyDescriptor, defineProperty, hasOwn,
	objectProto, nodeProto, elementProto, functionProto, functionAsyncProto, nativeProtos, nativeConstructors,
	isNative, scopeAllowed, defineWeakRef,
	setAttribute, eventRegistry,
} from "./core/utils.js";
import {
	timing,
} from "./core/timing.js";
import {
	execExpression, execExpressionProxy,
} from "./core/exec.js";
import {
	signalController, signalObserver, signalProxy, signalInstance, resolveSignal, signalSymb,
} from "./core/signal.js";
import {
	scopeInstance, scopeBase, scopeControllerContext, scopeController, scopeElementContext, scopeElementController,
} from "./core/scope.js";
import {
	builtinAttributes
} from "./core/attr-builtins.js";

/**
 * ScopeDom turns standard HTML attributes into reactive, scoped expressions using
 * modern web APIs. It is a Reactive DOM Orchestrator, where the DOM is the source of truth.
 * It operates on these core concepts:
 * 
 * Reactive DOM: The real DOM is the source of truth. Attributes like $if, $show, $class,
 *   $on-click, etc. are parsed and reactively managed - values changed in the DOM, reflect
 *   in scopes and vice versa.
 * 
 * Scope Hierarchy: A tree of scope objects that follow the DOM structure. Each element
 *   has a scopeElementController, and child scopes shadow parent scopes for variable
 *   resolution. $scope creates new scopes, $scope-name uses named controllers.
 * 
 * Expression Execution: Raw expression strings (like `count + 1`) are compiled into
 *   JavaScript via Function constructor, wrapped with `with(proxy)` to capture scope
 *   variables lookups. The proxy resolves variable lookups through the scope hierarchy.
 * 
 * Signal Reactive System: Push-pull reactive primitives for property change notification.
 *   Uses WeakMaps to track subscriptions across scope hierarchies.
 * 
 * DOM Mutation Observers: MutationObserver watches for new/removed elements, triggering
 *   connectElementAndChildren / disconnectElementAndChildren to keep scopes and DOM in sync.
 * 
 * Timing: Three concentric timing layers (defer/microtasks, compute queue, render/RAF)
 *   batch DOM updates efficiently, preventing layout thrashing.
 */

/**
 * Disables the document.defaultView property to prevent access.
 * 
 * This function redefines document.defaultView to return a simplified object
 * containing getComputedStyle. It also logs a console warning when accessed.
 */
const disableDocumentDefaultView = ()=>{
	try{ defineProperty(window.document,'defaultView',{
		get(){ return console.warn("ScopeDom: document.defaultView is disabled"), { __proto__:null, getComputedStyle:window.getComputedStyle.bind(window) }; }
	}); }
	catch(e){ console.warn("ScopeDom: Failed to disable document.defaultView\n",e); }
}

/**
 * Default initialization options for ScopeDom instances.
 * Each instance is configured by overriding the relevant option keys.
 * 
 * @typedef {object} initOptionsDefaults
 */
const initOptionsDefaults = {
	/** @type {boolean} Verbose developer logging */
	dev: false,
	/** @type {RegExp} Regex for parsing attribute names - group1: prefix, group2: name, group3: options */
	attribRegexMatch: /^(sd\-|\$)((?:[\.\w\d]+)(?:\-[\.\w\d]+)*?)((?:\:(?:[\.\w\d]+)(?:\-[\.\w\d]+)*)*)$/,
	/** @type {RegExp} Regex for parsing attribute parts */
	attribRegexNameParts: /([\.\w\d]+)/g,
	attribRegexOptions: /(?:\:((?:[\.\w\d]+)(?:\-[\.\w\d]+)*)*)/g,
	attribRegexOptionParts: /([\.\w\d]+)/g,
	/** @type {string} String for ignored attribute name */
	attribIgnore: '$ignore',
	// attribFormatTest: '$aa-bb-cc', // test these (if they exist), if fail, throw
	// attribOptionsFormatTest: '$aa-bb-cc:oa-ob',
	/** @type {boolean} Enable global context */
	globalContext: true,
	/** @type {boolean} Enable document context */
	documentContext: true,
	/** @type {boolean} Disable document default view */
	documentDefaultView: false,
	/** @type {scopeBase|object|null} Custom scope object */
	scope: null,
	/** @type {object|null} Attribute alias mappings */
	attributeAliases: null,
	/** @type {object|null} Attribute alias name key mappings */
	attributeAliasNameKeys: null,
	/** @type {boolean} Auto trigger ready callbacks */
	autoReady: true,
	/** @type {HTMLElement|null} Main Element (defaults to document.body) */
	element: null,
	/** @type {boolean} Prevent further instances */
	onlyInstance: true, // Prevent further instances
	/** @type {boolean} Enforce direct instance reference */
	privateInstance: false, // Enforces use of direct instance reference & prevent late plugins
	/** @type {boolean} Allow late plugin addition */
	allowLatePlugins: true, // Prevent pluginAdd after ScopeDom init (defaults to false on privateInstance)
	/** @type {boolean} Proxy all signals */
	signalProxyAll: true,
};
let initOptionsScriptTag = null;
DEV: { initOptionsDefaults.dev = true; }

/**
 * Default values for scope element attributes.
 * Each parsed ScopeDom attribute (`$attr:` syntax) is stored in an object
 * of this default structure, with values overridden by the parsed attribute.
 * 
 * @typedef {object} scopeElementAttribDefaults
 */
const scopeElementAttribDefaults = {
	/** @type {boolean} If this is a default attribute */
	isDefault: true,
	/** @type {string|null} Original attribute name */
	attribute: null,
	/** @type {string|null} Name key for the attribute */
	nameKey: null,
	/** @type {string|null} Parts of the name */
	nameParts: null,
	/** @type {string|null} Attribute value */
	value: null,
	/** @type {Map<string,scopeElementAttribOptionDefaults>|null} Options map */
	options: null,
};

/**
 * Default values for scope element attribute options.
 * Options are specified in the attribute value using the `$attr:` syntax
 * (e.g., `$if:once` has option key `once`). This is the default structure
 * for each parsed option in an options map.
 * 
 * @typedef {object} scopeElementAttribOptionDefaults
 */
const scopeElementAttribOptionDefaults = {
	/** @type {boolean} If this is a default attribute option */
	isDefault: false,
	/** @type {string|null} Original attribute name */
	attribute: null,
	/** @type {string|null} Name key for the option */
	nameKey: null,
	/** @type {Array<string>|null} String parts of the option */
	optionParts: null,
	/** @type {string|null} Option value */
	value: null
};

/**
 * Set containing all ScopeDom instances.
 * 
 * @type {Set<ScopeDom>}
 */
const allInstances = new Set();

/**
 * The main (first) ScopeDom instance.
 * Set when the very first ScopeDom instance is created or initialised.
 * 
 * @type {ScopeDom|null}
 */
let mainInstance = null;

/**
 * The restricted single instance when `{ onlyInstance:true }` is used.
 * Set to the instance when it's created.
 * 
 * @type {ScopeDom|null}
 */
let onlyInstance = null;

/**
 * Set of post-main plugins to be loaded after the main instance is created.
 * 
 * @type {Set<object|Function>|null}
 */
let pluginsPostMain = null;

/**
 * Object passed to scope controller callback function.
 * 
 * @typedef {object} ScopeDomCtrlCallbackObj
 * @property {Proxy|object|any} scope The proxy scope object
 * @property {ScopeDom} instance The ScopeDom instance
 * @property {scopeController} controller The scope controller
 * @property {typeof signalController.prototype.signal} signal Signal helper method
 * @property {typeof signalController.prototype.createSignal} createSignal Create signal method
 * @property {typeof signalController.prototype.defineSignal} defineSignal Define signal method
 * @property {typeof signalController.prototype.assignSignals} assignSignals Assign signals method
 * @property {typeof signalController.prototype.computeSignal} computeSignal Compute signal method
 * @property {typeof signalController.prototype.proxySignal} proxySignal Proxy signal method
 * @property {typeof signalController.prototype.defineProxySignal} defineProxySignal Define proxy signal method
 * @property {typeof signalController.prototype.preventUpdates} preventUpdates Prevent updates method
 * @property {typeof signalController.prototype.preventObservers} preventObservers Prevent observers method
 * @property {typeof signalController.prototype.resolveSignal} resolveSignal Resolve signal proxy/instance to a raw value method
 */

/**
 * Callback for scope controller functions.
 *
 * @callback ScopeDomCtrlCallback
 * @param {ScopeDomCtrlCallbackObj} detailsObject
 */

/**
 * Creates and manages reactive scopes tied to DOM nodes, parsing attributes and orchestrating
 * expression execution, signals, plugins, and batched DOM updates.
 * 
 * The ScopeDom class is the entry point for reactive DOM functionality. It does not implement
 * individual reactive features itself (attributes, signals, expressions) - these are delegated
 * to core modules. The ScopeDom class coordinates how those features interact by:
 * - Connecting/disconnecting elements to scope contexts
 * - Parsing and mapping attributes across the DOM tree
 * - Managing DOM-ready lifecycle and timing-based updates
 * - Initializing and exposing plugin system hooks
 * 
 * @class ScopeDom
 */
class ScopeDom {
	
	/**
	 * (Static) Parse script tag attributes for automatic initialisation.
	 * 
	 * Scans the current `<script>` tag for two special attributes:
	 *   - data-scopedom-init - Triggers auto-initialization of a ScopeDom instance
	 *   - data-scopedom-options='{"globalContext":false,...}' - Passes JSON-formatted configuration options to override defaults
	 * 
	 * A `{ privateInstance:true }` option is prohibited here on the script-tag auto-init path only (a private instance cannot be created  via `data-scopedom-init`); `ScopeDom.init()` itself forwards options to the constructor.
	 * 
	 * @static
	 */
	static setupScriptTag(){
		ScopeDom.setupScriptTag = noopFn;
		// Check attributes on current script
		for(let script=document?.currentScript;script;script=0){
			// Options data-scopedom-options='{"globalContext":false,"documentContext":true,"documentDefaultView":false,"signalProxyAll":true}'
			try{
				let json, str = script?.getAttribute('data-scopedom-options') || null;
				if(str && typeof str==='string') json = JSON.parse(str);
				if(json && typeof json==='object' && Object.keys(json).length>0){
					initOptionsScriptTag = { __proto__:null, ...json };
					if(initOptionsScriptTag.dev) console.log("scopeDOM: loaded options from script tag");
				}
			} catch(err){ console.error("scopeDOM: failed to load options from script tag",err,script); }
			// Init data-scopedom-init
			if(script?.getAttribute('data-scopedom-init')===''){
				try{
					if(mainInstance){
						console.log("ScopeDom: main instance is already initialised");
						return;
					}
					if(initOptionsScriptTag && 'privateInstance' in initOptionsScriptTag && initOptionsScriptTag.privateInstance){
						console.log("scopeDOM: init via script tag cannot be used with option { privateInstance:true }");
						return;
					}
					let instance = ScopeDom.init();
					if(instance.options.dev) console.log("scopeDOM: init from script tag");
				} catch(err){ console.error("scopeDOM: failed to init from script tag",err,script); }
			}
		}
	}
	
	/**
	 * (Static) Initialise the main instance of ScopeDom.
	 * 
	 * Creates and initialises the main ScopeDom instance, then begins DOM watching.
	 * This is typically called from a script tag with data-scopedom-init attribute.
	 * Only one main instance can exist - subsequent calls throw an error.
	 * 
	 * @static
	 * @param {initOptionsDefaults|object|null} [initOptions={}] Configuration options forwarded to the constructor
	 * @returns {ScopeDom} The newly created ScopeDom instance
	 * @throws {Error} If main instance has already been initialised
	 */
	static init(initOptions={}){
		if(mainInstance) throw new Error("ScopeDom: main instance is already initialised");
		let instance = new ScopeDom(initOptions);
		return instance.beginDomWatching(), instance;
	}
	
	/**
	 * (Static) Get the main instance of ScopeDom if it has already been initialised.
	 * 
	 * Returns the main (public) instance. If it was created with `{ privateInstance:true }`,
	 * an error is thrown instead - in that case you must keep and use the direct reference
	 * returned from `init()`/the constructor, as it cannot be fetched again. `{ privateInstance:true }`
	 * also disables late plugin adding (see `pluginAdd`).
	 * 
	 * @static
	 * @returns {ScopeDom} The main instance of ScopeDom
	 * @throws {Error} If the main instance has not yet been initialised, or if it's private
	 */
	static getInstance(){
		if(!mainInstance) throw new Error("ScopeDom: no main instance, use ScopeDom.init");
		if(mainInstance.options.privateInstance) throw new Error("ScopeDom: main instance is private, directly reference that instance instead");
		return mainInstance;
	}
	
	/**
	 * (Static) Define a scoped controller function on the main ScopeDom instance's global scope.
	 * 
	 * A scope controller is a function that runs inside the scope's context, giving access
	 * to signal helpers (signal, createSignal, defineSignal, etc.) and the Proxy scope object.
	 * Controllers can be named (for keyed access) or unnamed (the default controller).
	 * 
	 * @static
	 * @param {Function|string|null} [name=null] Scope controller name (used with $scope-name). Can also pass a function directly as first argument as a shorthand.
	 * @param {ScopeDomCtrlCallback} [fn=null] The controller function. The default controller is executed immediately. Named controllers run later, at element connection. A context object (see {@link ScopeDomCtrlCallbackObj}) is passed to it.
	 * @returns {ScopeDom|undefined} The main ScopeDom instance (or nothing when the default controller is cleared)
	 */
	static controller(name=null,fn=null){
		return ScopeDom.getInstance().controller(name,fn);
	}
	
	/**
	 * (Static) Add a plugin to all existing and future ScopeDom instances.
	 * 
	 * This method iterates over all registered ScopeDom instances and attempts
	 * to add the plugin to each one. If the main instance has `allowLatePlugins:false`,
	 * an error is thrown. Otherwise each instance's per-instance `pluginAdd(plugin)`
	 * runs; instances whose `allowLatePlugins` is `false` are skipped silently, while a
	 * `console.error` is logged only when a per-instance add returns false.
	 * 
	 * Later instances created will add the plugins during their construction.
	 * 
	 * @static
	 * @param {object|Function} plugin Plugin object (with lifecycle hooks) or constructor function. If a constructor, it is called as `new plugin(ScopeDom, instance)`.
	 * @returns {boolean} Always true (even if some instances rejected the plugin)
	 * @throws {Error} If the main instance has late plugin adding disabled
	 */
	static pluginAdd(plugin){
		if(mainInstance && !mainInstance.options.allowLatePlugins) throw new Error("ScopeDom: late plugin adding is disabled, due to main instance { allowLatePlugins:false }");
		for(let inst of allInstances){
			if(inst.options.allowLatePlugins) inst.pluginAdd(plugin) || console.error("ScopeDom: failed to add plugin to an instance");
		}
		return true;
	}
	
	/** @type {scopeBase} Scope base/object */
	scope = null;
	/** @type {initOptionsDefaults} Configuration options for this instance */
	options = null;
	/** @type {HTMLElement|null} The main element being watched */
	mainElement = null;
	/** @type {scopeController} The scope controller instance */
	scopeCtrl = null;
	/** @type {eventRegistry} Event Registry */
	eventRegistry = null;
	/** @type {Map} Named controllers map */
	namedControllers = null;
	/** @type {Map} Cache for DOM watchers */
	cacheWatchObservers = null;
	/** @type {WeakSet} Cache for connected nodes */
	cacheConnectedNodes = null;
	/** @type {Set} Pending connection nodes */
	pendingConnectNodes = null;
	/** @type {Map} Pending element loaded callbacks */
	pendingOnElementLoaded = null;
	/** @type {WeakMap} Cache for element scope controllers */
	cacheElementScopeCtrls = null;
	/** @type {WeakMap} Cache for element attributes */
	cacheElementAttribs = null;
	/** @type {WeakMap} Cache for element attribute defaults */
	cacheElementAttribsDefaults = null;
	/** @type {WeakSet} Nodes to ignore */
	ignoreNodes = null;
	/** @type {WeakMap} Element-related event listeners */
	elementRelatedEventListeners = null;
	/** @type {WeakMap} Element extra scopes: element -> array -> objects/elements */
	elementExtraScopes = null;
	/** @type {WeakMap} Element isolated scopes */
	elementIsolatedScopes = null;
	/** @type {WeakMap} Alias element -> Source / Original element, for cache keys */
	elementSources = null;
	/** @type {Set} Ready callbacks listeners */
	onReadyListeners = null;
	/** @type {Set} DOM ready callbacks listeners */
	onDOMReadyListeners = null;
	/** @type {boolean} Flag indicating if currently executing onReady callbacks */
	isDuringOnReady = false;
	/** @type {MutationObserver|null} DOM observer for main element */
	domWaitForMain = null;
	/** @type {MutationObserver|null} DOM observer for DOM tree */
	domObserver = null;
	/** @type {builtinAttributes|null} Built-in attributes handler */
	builtinAttribs = null;
	/** @type {object} Plugin system object */
	plugins = null;
	/** @type {boolean} */
	dev = initOptionsDefaults.dev;
	
	/**
	 * Initialise a new ScopeDom instance
	 * 
	 * @constructor
	 * @param {initOptionsDefaults|object|null} initOptions Configuration options for the instance
	 * @throws {Error} If a private instance is already initialised, if documentContext is false when globalContext isn't, or onlyInstance is true when the main instance already exists
	 */
	constructor(initOptions={}){
		if(onlyInstance) throw new Error("ScopeDom: a private instance is already initialised");
		initOptions = { __proto__:null, ...initOptionsScriptTag, ...initOptions };
		/** @type {initOptionsDefaults} Configuration options for this instance */
		let options = { __proto__:null, ...initOptionsDefaults, ...initOptions };
		if(!options.globalContext && options.documentContext && !options.documentDefaultView && window.document) disableDocumentDefaultView();
		else if(options.globalContext && !options.documentContext) throw new Error("ScopeDom: For documentContext to be false, globalContext must also be false");
		if(options.onlyInstance && mainInstance) throw new Error("ScopeDom: only the main (first) instance can use { onlyInstance:true }");
		if(options.onlyInstance) onlyInstance = this;
		if(!mainInstance) mainInstance = this;
		allInstances.add(this);
		// Create Scope for scopeController
		this.scope = options.scope===Object(options.scope) ? options.scope : new scopeBase();
		this.options = options;
		this.mainElement = options.element || null;
		this.scopeCtrl = new scopeController(this.scope,null,null,false,this);
		this.eventRegistry = this.scopeCtrl.eventRegistry;
		this.namedControllers = new Map();
		this.cacheWatchObservers = new Map();
		this.cacheConnectedNodes = new WeakSet();
		this.pendingConnectNodes = new Set();
		this.pendingOnElementLoaded = new Map();
		this.cacheElementScopeCtrls = new WeakMap();
		this.cacheElementAttribs = new WeakMap();
		this.cacheElementAttribsDefaults = new WeakMap();
		this.ignoreNodes = new WeakSet();
		this.elementRelatedEventListeners = new WeakMap();
		this.elementExtraScopes = new WeakMap(); // element -> array -> objects/elements
		this.elementIsolatedScopes = new WeakSet();
		this.elementSources = new WeakMap();
		this.onReadyListeners = new Set();
		this.onDOMReadyListeners = new Set();
		this.isDuringOnReady = false;
		this.domWaitForMain = null;
		this.domObserver = null;
		this.builtinAttribs = new builtinAttributes(this);
		this.dev = !!this.options.dev;
		// Dev notice
		DEV: { if(this.dev && !options.signalProxyAll) console.warn("ScopeDom: signalProxyAll is `false`, signal reactivity will be disabled for most expressions"); }
		// Dev debugger tools
		DEV: { if(ScopeDom.debugger) this.debugger = ScopeDom.debugger; }
		// Plugins
		this.plugins = { init:false, register:new Set(), onConnect:new Set(), onDisconnect:new Set(), onPluginAdd:new Set(), onExpression:new Set() };
		try{ this.initPlugins(); }catch(err){ console.error("ScopeDom: error during initPlugins:",err); }
		if(mainInstance===this){
			pluginsPostMain = new Set();
			for(let p of Object.values(window.ScopeDomPlugins||[])) pluginsPostMain.add(p);
		}
		if(options.privateInstance && !('allowLatePlugins' in initOptions)) options.allowLatePlugins = false;
		Object.freeze(this.options);
	}
	
	/**
	 * Start a MutationObserver to observe for changes on the DOM.
	 * 
	 * Begins watching the main element or document.body for DOM changes.
	 * Triggers scanning and ready callbacks when main element is found.
	 */
	beginDomWatching(){
		if(this.mainElement || document.body) return this.#domOnMainElement();
		this.domWaitForMain = new MutationObserver(this.#domWaitForMainElement.bind(this));
		this.domWaitForMain.observe(document.head.parentNode,{ __proto__:null, subtree:false, childList:true, attributes:false });
	}
	
	/**
	 * MutationObserver callback for the transient wait-for-body observer.
	 * 
	 * Fires when document.head.parentNode receives child list changes. Triggers the
	 * main DOM initialization once document.body becomes available.
	 * 
	 * @private
	 * @param {MutationRecord[]|null} muts Mutation records from domWaitForMain
	 */
	#domWaitForMainElement(muts){
		if(document.body) this.#domOnMainElement();
	}
	
	/**
	 * Transition from waiting-for-body to full DOM observation.
	 * 
	 * Sets this.mainElement to document.body, disconnects the transient domWaitForMain
	 * observer, then starts subtree-wide domObserver and begins depth-first scanning
	 * of all existing elements. Optionally triggers on-ready callbacks via
	 * setReadyOnDomLoaded() and setReadyOnRaf().
	 * 
	 * @private
	 */
	#domOnMainElement(){
		if(!this.mainElement) this.mainElement = document.body;
		if(this.domWaitForMain){
			this.domWaitForMain.disconnect();
			this.domWaitForMain = null;
		}
		this.watchDomTree(this.mainElement);
		this.scanDomTree(this.mainElement);
		if(this.options.autoReady){
			this.setReadyOnDomLoaded();
			this.setReadyOnRaf();
		}
	}
	
	// Scope Handling
	
	/**
	 * Define a user/dev-defined scope controller, and run the default controller eagerly.
	 * 
	 * Two shapes are accepted:
	 * - controller(fn) - shorthand for the default controller. A bare function as the first argument is treated as `fn`
	 *   and its name becomes null.
	 * - controller(name, fn) - a named controller, resolved later via the $scope-name attribute at element connection.
	 *   The name may also be null/void/false, in which case the default controller is used.
	 * 
	 * The default controller runs immediately: it builds the execExpression proxy (with useSignalProxy = !!signalProxyAll,
	 * so assignments on $scope route through the signal proxy set trap, see exec.js #setResolve), then calls `fn` via
	 * {@link handleScopeCtrlFn} so that $scope is that proxy. A named controller is only registered into
	 * namedControllers here and executed later, when its element connects.
	 * Passing both name and fn as null/void disables and empties the default controller, returning void.
	 * 
	 * @param {Function|string|null} [name] Scope controller name (for keyed access). Pass a bare function as first argument for the default controller.
	 * @param {ScopeDomCtrlCallback} [fn] The controller function. A context object (see {@link ScopeDomCtrlCallbackObj}) is passed to it.
	 * @returns {ScopeDom|undefined} The ScopeDom instance, or void when disabling the default controller
	 * @throws {Error} If arguments are incorrect, or if the named controller already exists
	 */
	controller(name=null,fn=null){
		if(typeof name==="function") return this.controller(null,name);
		if(name===null || name===false || name===void 0) name = null;
		if(fn===null || fn===false || fn===void 0) fn = null;
		if(name===null && fn===null){ // Disable/Empty default scopeController
			this.namedControllers.set(null,{ __proto__:null, element:null, name, fn });
			return;
		}
		if(!(typeof fn==="function")) throw new Error("ScopeDom: controller params must be (name,function) or (function)");
		if(name!==null) name = ''+name;
		if(this.namedControllers.has(name)) throw new Error(`ScopeDom: controller '${name===null?'default':`"${name}"`}' already exists, specify a different name`);
		let ctrl = { __proto__:null, element:null, name, fn };
		this.namedControllers.set(name,ctrl);
		// Default Controller
		if(name===null){
			let scope = this.scopeCtrl.scope, { globalContext, signalProxyAll } = this.options;
			let setScopes=new Set(); for(let s=scope; s && s!==Object; s=mtCacheGetPrototypeOf(s)) setScopes.add(s); 
			let proxy = new execExpressionProxy({ __proto__:null,
				mainScopes: [scope], getScopes: new Set([this.scopeCtrl.execContext,scope]), setScopes,
				scopeUseOwn: null, silentHas: false,
				globalObj: window, globalsHide: !globalContext, globalCatch: execExpression.throwGlobalAccessError,
				scopeCtrl: this.scopeCtrl,
				useSignalProxy: !!signalProxyAll, returnSignals: false,
				unscopables: null,
			});
			this.handleScopeCtrlFn(proxy,fn);
		}
		return this;
	}
	
	/**
	 * Signal helper method names to extract from the signalController and inject into the callback object.
	 * 
	 * These are the exact signal-controller method names injected into the callback object (as `ScopeDomCtrlCallbackObj`,
	 * see `handleScopeCtrlFn`).
	 * 
	 * @private
	 * @type {Array<string>}
	 */
	#scopeCtrlFnArgs = ['signal','createSignal','defineSignal','assignSignals','computeSignal','proxySignal','defineProxySignal','preventUpdates','preventObservers','resolveSignal'];
	
	/**
	 * Handle scope controller function execution.
	 * 
	 * Invokes `fn` with a single argument object: `scope` is the execExpression proxy (assignments on $scope therefore route through the signal proxy set trap, see exec.js #setResolve), along with `instance`, `controller`, `signalCtrl`, and the signal-helper methods from {@link #scopeCtrlFnArgs} (signal, createSignal, defineSignal, assignSignals, computeSignal, proxySignal, defineProxySignal, preventUpdates, preventObservers, resolveSignal) bound to the signal controller.
	 * 
	 * @param {Proxy|object} proxy The proxy object for scope access
	 * @param {ScopeDomCtrlCallback} fn The controller function to execute
	 */
	handleScopeCtrlFn(proxy,fn){
		let signalCtrl = this.scopeCtrl.signalCtrl, signalMethods = Object.fromEntries(
			this.#scopeCtrlFnArgs.map(k=>[k,signalCtrl[k].bind(signalCtrl)])
		);
		fn.apply(proxy,[{ scope:proxy, instance:this, controller:this.scopeCtrl, signalCtrl, ...signalMethods }]);
	}
	
	// Element Scanning & Watching
	
	/**
	 * Scan and connect DOM tree.
	 * 
	 * Alias of connectElementAndChildren.
	 * 
	 * @param {...*} args Arguments passed to connectElementAndChildren
	 */
	scanDomTree(...args){ return this.connectElementAndChildren(...args); }
	
	/**
	 * Watch DOM tree for changes using MutationObserver.
	 * 
	 * @param {HTMLElement} element The element to watch
	 */
	watchDomTree(element){
		if(this.cacheWatchObservers.has(element)) return;
		this.domObserver = new MutationObserver(this.#domTreeObserver.bind(this));
		this.cacheWatchObservers.set(element,this.domObserver);
		this.domObserver.observe(element,{ subtree:true, childList:true, attributes:false });
	}
	
	/**
	 * MutationObserver callback for the persistent subtree observer.
	 * 
	 * Processes all mutation records: connected elements are processed via
	 * connectElementAndChildren (depth-first connect with ancestor-before-descendant
	 * ordering), disconnected elements are unwrapped via disconnectElementAndChildren.
	 * When nodes are added, the pending connected-node queue is checked afterward.
	 * 
	 * @private
	 * @param {MutationRecord[]} muts Mutation records from domObserver subtree watch
	 */
	#domTreeObserver(muts){
		let check = false;
		for(let m of muts){
			if(m.addedNodes.size>0) check = true;
			for(let e of m.addedNodes) this.connectElementAndChildren(e,void 0,void 0,true);
			for(let e of m.removedNodes) this.disconnectElementAndChildren(e);
		}
		if(check) this.checkPendingConnectElements();
	}
	
	/**
	 * Set up ready callback when DOM becomes interactive or complete.
	 * 
	 * Triggers onReady immediately if document.readyState !== 'loading'.
	 * Otherwise listens for readystatechange events at 'interactive' and 'complete'.
	 */
	setReadyOnDomLoaded(){
		if(document.readyState!=='loading') this.triggerOnReady(); // Do not delay this
		this.eventRegistry.add(document,'readystatechange',this.#boundOnDOMReadyStateChange,{ capture:true, passive:true, once:false });
	}
	
	/**
	 * DOM readiness state machine: 0 = uninitialized, 1 = interactive, 2 = complete.
	 * 
	 * Updated by #onDOMReadyStateChange in response to readystatechange events.
	 * Used by isElementLoaded to gate processing of partially-loaded DOM nodes.
	 * 
	 * @private
	 * @type {number}
	 */
	#domState = 0;
	
	/**
	 * Bound readystatechange listener for document.
	 * 
	 * Bound once during construction to avoid re-binding on every event.
	 * 
	 * @private
	 * @type {Function}
	 */
	#boundOnDOMReadyStateChange = this.#onDOMReadyStateChange.bind(this);
	
	/**
	 * readystatechange event listener for document.
	 * 
	 * Tracks DOM readiness state machine: 'interactive' -> state 1 (calls triggerOnReady
	 * for interactive-ready callbacks), 'complete' -> state 2 (removes the listener and
	 * calls triggerOnReady with domComplete=true for full-load callbacks).
	 * 
	 * @private
	 * @param {Event} evt readystatechange event (unused, consumed internally)
	 */
	#onDOMReadyStateChange(evt){
		switch(document.readyState){
			case 'interactive':
				this.#domState = 1;
				this.triggerOnReady();
			break;
			case 'complete':
				this.#domState = 2;
				this.eventRegistry.remove(document,'readystatechange',this.#boundOnDOMReadyStateChange);
				this.triggerOnReady(true);
			break;
		}
	}
	
	/**
	 * Set up ready callback to fire on next requestAnimationFrame.
	 */
	setReadyOnRaf(){
		if(!this.onReadyListeners) return;
		timing.onceAnimation(this,'readyOnRaf',this.triggerOnReady.bind(this));
	}
	
	/**
	 * Check if the ready lifecycle has completed (all listeners cleared).
	 * 
	 * Returns true when all on-ready listeners have been triggered and cleared.
	 * Useful for checking whether initPlugins and DOM scanning have finished.
	 * 
	 * @returns {boolean} True if the DOM-ready lifecycle has completed
	 */
	isReady(){ return !this.onReadyListeners; }
	
	/**
	 * Check if the DOM-ready lifecycle has completed (all DOM-ready listeners cleared).
	 * 
	 * Returns true when all onDOMReady listeners have been triggered and cleared.
	 * 
	 * @returns {boolean} True if the DOM-ready lifecycle has completed
	 */
	isDOMReady(){ return !this.onDOMReadyListeners; }
	
	/**
	 * Trigger all registered ready callbacks.
	 * 
	 * @param {boolean} [domComplete=false] DOM is complete
	 */
	triggerOnReady(domComplete=false){
		this.checkPendingConnectElements();
		if(this.onReadyListeners){
			this.#handleOnReadyUpdate();
		}
		if(this.onDOMReadyListeners && domComplete){
			timing.deferTask(this.#handleOnReadyDOM.bind(this));
		}
	}
	
	/**
	 * Execute all on-ready listeners and trigger $update for plugin/application hooks.
	 * 
	 * Batches the compute queue to run before the animation frame, marks isDuringOnReady
	 * for instant-call gating, clears the listener list, fires all callbacks, emits
	 * $update to scope-level listeners ($emit), forces compute queue to empty, then
	 * defers #endOnReady to reset the isDuringOnReady flag after the microtask turn.
	 * 
	 * Uses three-layer timing integration: deferNextCompute for the compute queue,
	 * deferTask to defer endOnReady, and $update emits to scopeControllerContext listeners.
	 * 
	 * @private
	 */
	#handleOnReadyUpdate(){
		if(!this.onReadyListeners) return;
		// Force next compute batch to run before animation frame
		timing.deferNextCompute();
		// Mark isDuringOnReady for instant calls
		this.isDuringOnReady = true;
		// Get on-ready listeners, disable list & execute listeners
		let list = this.onReadyListeners;
		this.onReadyListeners = null;
		for(const fn of list) try{ fn(); }catch(err){ console.error(err); }
		// Trigger $update for any plugins or applications that use it
		this.scopeCtrl.$emitScopeUpdate();
		// Force run compute queue to empty it
		timing.deferNextCompute();
		timing.queueCompute();
		// Finish on-ready update
		originalDefer(this.#endOnReady.bind(this));
	}
	
	/**
	 * Execute all onDOMReady listeners when the DOM is complete.
	 * 
	 * Called from triggerOnReady with domComplete=true, after the DOM complete
	 * lifecycle event fires. Drains the onDOMReadyListeners list and invokes
	 * each registered callback, logging errors individually.
	 * 
	 * @private
	 */
	#handleOnReadyDOM(){
		if(!this.onDOMReadyListeners) return;
		let list = this.onDOMReadyListeners;
		this.onDOMReadyListeners = null;
		for(const fn of list) try{ fn(); }catch(err){ console.error(err); }
	}
	
	/**
	 * Reset isDuringOnReady after the ready update cycle completes.
	 * 
	 * Called via originalDefer after #handleOnReadyUpdate - this defers the
	 * flag reset to the next microtask turn, allowing the compute queue to
	 * run and DOM updates to apply before the flag is cleared.
	 * 
	 * @private
	 */
	#endOnReady(){
		this.isDuringOnReady = false;
	}
	
	/**
	 * Listen for when the DOM is first interactive or complete.
	 * 
	 * If on-ready has passed, it defers the callback, or runs instantly (defer=false).
	 * 
	 * @param {Function} fn Callback function to execute
	 * @param {boolean} [delay=true] Defer microtask or run instantly
	 */
	onReady(fn,delay=true){
		if(this.onReadyListeners) this.onReadyListeners.add(fn);
		else if(delay) timing.deferTask(fn);
		else fn();
	}
	
	/**
	 * Listen for when the DOM is complete (after content such as scripts, css & images).
	 * 
	 * This is only used in specific situations.
	 * Use {@link onReady} if you can instead.
	 * 
	 * If DOM-ready has passed, it defers the callback, or runs instantly (defer=false).
	 * 
	 * @param {Function} fn Callback function to execute
	 * @param {boolean} [defer=true] Defer to microtask
	 */
	onDOMReady(fn,defer=true){
		if(this.onDOMReadyListeners) this.onDOMReadyListeners.add(fn);
		else if(defer) timing.deferTask(fn);
		else fn();
	}
	
	/**
	 * Register a callback to be called when an element is loaded.
	 * 
	 * @param {HTMLElement} element The element to watch
	 * @param {Function} fn Callback function to execute when element is loaded
	 */
	onElementLoaded(element,fn){
		if(this.isElementLoaded(element)) try{ fn(); }catch(err){ console.error(err); }
		else {
			if(!this.pendingOnElementLoaded.has(element)) this.pendingOnElementLoaded.set(element,new Set());
			this.pendingOnElementLoaded.get(element).add(fn);
		}
	}
	
	/**
	 * Check if an element has been loaded into the DOM.
	 * 
	 * Logic:
	 * - If element is not connected to dom, returns false.
	 * - If DOM state is complete, it always returns true.
	 * - If DOM state is interactive, and partial=true, returns true.
	 * - If element is a text node, and it's next sibling is a non-text node, returns true.
	 * - If hasChildNodes=true, and any child nodes exist, returns true.
	 * - If element or any parent element has a next sibling node, returns true.
	 * 
	 * @param {HTMLElement} element The element
	 * @param {boolean} hasChildNodes Check if the element has any children
	 * @param {boolean} partial Allows DOM state 'interactive'
	 * @returns {boolean} True/False
	 */
	isElementLoaded(element,hasChildNodes=false,partial=false){
		if(!element.isConnected) return false;
		if(partial && this.#domState===1) return true;
		else if(this.#domState===2) return true;
		if(element.nodeType===textNodeType && element.nextSibling && element.nextSibling.nodeType!==textNodeType) return true;
		if(hasChildNodes && (element?.childNodes?.length>0 || element?.content?.childNodes?.length>0)) return true;
		for(let e=element; e; e=e.parentNode) if(e.nextSibling) return true;
		return false;
	}
	
	/**
	 * Check if an element should be ignored based on ignore attributes.
	 * 
	 * @param {HTMLElement} element The element to check
	 * @param {boolean} [checkParents=false] Check parent elements
	 * @returns {boolean} True if element should be ignored
	 */
	isElementIgnored(element,checkParents=false){
		for(let e=element; e; e=checkParents?e.parentNode:null){
			if(this.ignoreNodes.has(e)) return true;
			if(e.nodeType===elementNodeType && e.hasAttribute(this.options.attribIgnore)){
				this.ignoreNodes.add(e);
				return true;
			}
		}
		return false;
	}
	
	// Element Connection
	
	/**
	 * Connect an element and all its children.
	 * 
	 * @param {HTMLElement} element The element to connect
	 * @param {boolean} [act=true] Connect elements (act=false on recursive descent)
	 * @param {Set} [list] Set of elements being processed
	 * @param {boolean} [checkIgnoreParents=false] Check parent elements for ignore attributes
	 */
	connectElementAndChildren(element,act=true,list=new Set(),checkIgnoreParents=false){ // Connect parent before children
		// Stop early: comment nodes get a minimal connect; non-elements, SCRIPT, STYLE are skipped entirely
		if(element.nodeType===commentNodeType){ this.connectElement(element); return; }
		if(element.nodeType!==elementNodeType || element.nodeName==='SCRIPT' || element.nodeName==='STYLE') return;
		if(this.isElementIgnored(element,checkIgnoreParents)) return;
		// Queue this element, then recurse into children (depth-first, parent-before-children).
		// TEMPLATE / SVG / ShadowRoot recursion is stopped so plugins (not the main scanner) handle those.
		list.add(element);
		if(element.childNodes && element.nodeName!=='TEMPLATE' && element.nodeName!=='svg' && !element.shadowRoot) for(let e of Array.from(element.childNodes)) this.connectElementAndChildren(e,false,list);
		// Only process elements that are currently connected to the live DOM - disconnected nodes are deferred
		if(act) for(let e of list.values()) if(e.isConnected) this.connectElement(e);
	}
	
	/**
	 * Disconnect an element and all its children.
	 * 
	 * @param {HTMLElement} element The element to disconnect
	 * @param {boolean} [act=true] Disconnect elements
	 * @param {Set} [list] Set of elements being processed
	 */
	disconnectElementAndChildren(element,act=true,list=new Set()){ // Disconnect children before parent
		if(this.isElementIgnored(element,true)) return;
		// Disconnect children FIRST (depth-first) before processing this element
		if(element.childNodes) for(let e of Array.from(element.childNodes)) this.disconnectElementAndChildren(e,false,list);
		list.add(element);
		// Only process elements no longer connected to the live DOM
		if(act) for(let e of list.values()) if(!e.isConnected) this.disconnectElement(e);
	}
	
	/**
	 * Element is being connected (added into DOM).
	 * 
	 * @param {HTMLElement} element Connected element
	 */
	connectElement(element){
		if(this.pendingConnectNodes.has(element) && !this.isElementLoaded(element,true)) return;
		if(element!==this.mainElement && !this.isElementLoaded(element,true)){ this.pendingConnectNodes.add(element); return; }
		if(this.cacheConnectedNodes.has(element)) return;
		this.cacheConnectedNodes.add(element);
		this.pendingConnectNodes.delete(element);
		this.triggerElementConnect(element);
	}
	
	/**
	 * Element is being disconnected (removed from DOM).
	 * 
	 * @param {HTMLElement} element Disconnected element
	 */
	disconnectElement(element){
		if(!this.cacheConnectedNodes.has(element)){ this.cleanupDisconnected(element); return; }
		this.triggerElementDisconnect(element);
		this.cleanupDisconnected(element,true);
	}
	
	/**
	 * Final pass to connect and trigger onElementLoaded for elements that were deferred earlier.
	 * 
	 * Iterates pendingConnectNodes and triggers connectElementAndChildren for any that are now
	 * isElementLoaded. Also triggers onElementLoaded callbacks for any element that was deferred
	 * waiting for loading (eg, template elements). Called from triggerOnReady and the MutationObserver.
	 */
	checkPendingConnectElements(){
		for(let e of this.pendingConnectNodes) if(this.isElementLoaded(e,true)) this.connectElementAndChildren(e);
		for(let [e,cbList] of this.pendingOnElementLoaded) if(this.isElementLoaded(e)){
			for(let cb of cbList) try{ cbList.delete(cb); cb(); }catch(err){ console.error(err); }
			this.pendingOnElementLoaded.delete(e);
		}
	}
	
	// Attrib Handling
	
	/**
	 * Find ScopeDom attributes for an element.
	 * 
	 * @param {HTMLElement} element The element
	 * @param {boolean} [useCache=true] Use cached results
	 * @param {boolean} [checkConnected=true] Check if element is connected
	 * @returns {Map<string,scopeElementAttribDefaults>|null}
	 */
	elementAttribs(element,useCache=true,checkConnected=true){
		if(checkConnected && (!this.cacheConnectedNodes.has(element) || !element.isConnected)) return null;
		if(useCache && this.cacheElementAttribs.has(element)) return this.cacheElementAttribs.get(element);
		let rawAttribs = element.attributes;
		if(!rawAttribs) return null;
		let attribs = new Map(), rawAliases = this.options.attributeAliases||null, nkAliases = this.options.attributeAliasNameKeys||null;
		for(let { name:aName, value } of rawAttribs){
			if(rawAliases && hasOwn(rawAliases,aName)) aName = rawAliases[aName];
			let optionsParts, [ _, prefix, nameFull, optionsFull ] = regexExec(aName,this.options.attribRegexMatch) || [];
			if(optionsFull!==void 0 && optionsFull.length>0) optionsParts = regexMatchAllFirstGroup(optionsFull,this.options.attribRegexOptions);
			if(nameFull===void 0 || nameFull.length===0) continue;
			let nameParts = regexMatchAllFirstGroup(nameFull,this.options.attribRegexNameParts);
			if(nameParts.length<=0) continue;
			if(value?.length===0) value = null;
			let isDefault = nameParts[0]==='default';
			let nameKey = nameParts.join(' ');
			if(nkAliases && hasOwn(nkAliases,nameKey)) nameKey = nkAliases[nameKey];
			let attrib = attribs.get(nameKey);
			if(!attrib) attribs.set(nameKey,attrib={ __proto__:null, ...scopeElementAttribDefaults, isDefault, attribute:aName, nameKey, nameParts, value:null, options:new Map() });
			if(optionsParts!==void 0 && optionsParts.length>0){
				for(let opt of optionsParts){
					let optionParts = regexMatchAllFirstGroup(opt,this.options.attribRegexOptionParts);
					let optionKey = optionParts.join(' ');
					attrib.options.set(optionKey,{ __proto__:null, ...scopeElementAttribOptionDefaults, isDefault, attribute:aName, nameKey:optionKey, optionParts, value });
				}
			}
			else attrib.value = value;
		}
		if(useCache && attribs.size>0) this.cacheElementAttribs.set(element,attribs);
		return attribs;
	}
	
	/**
	 * Find ScopeDom default attributes for an element by traversing up the DOM tree.
	 * 
	 * @param {HTMLElement} element The element to find defaults for
	 * @param {boolean} [useCache=true] Use cached results
	 * @param {boolean} [checkConnected=true] Check if element is connected
	 * @returns {Map<string,scopeElementAttribDefaults>|null} Map of default attribute names to attribute objects
	 */
	elementFindDefaults(element,useCache=true,checkConnected=true){
		if(checkConnected && (!this.cacheConnectedNodes.has(element) || !element.isConnected)) return null;
		if(useCache && this.cacheElementAttribsDefaults.has(element)) return this.cacheElementAttribsDefaults.get(element);
		let defaults = new Map(), nkAliases = this.options.attributeAliasNameKeys||null;
		for(let e=element; e; e=e.parentNode){
			let attribs = this.elementAttribs(e,useCache,checkConnected);
			if(!attribs || attribs.size===0) continue;
			for(let [attribName,attrib] of attribs){
				let { nameParts, attribute, options } = attrib;
				if(options.size===0 || nameParts.length<=1 || nameParts[0]!=='default') continue;
				nameParts = nameParts.slice(1);
				let nameKey = nameParts.join(' ');
				if(nkAliases && hasOwn(nkAliases,nameKey)) nameKey = nkAliases[nameKey];
				let defaultAttrib = defaults.get(nameKey);
				if(!defaultAttrib) defaults.set(nameKey,defaultAttrib={ __proto__:null, ...scopeElementAttribDefaults, isDefault:true, attribute, nameKey, nameParts, value:null, options:new Map() });
				for(let [optKey,option] of options){
					if(!defaultAttrib.options.has(optKey)) defaultAttrib.options.set(optKey,option);
				}
			}
		}
		if(useCache && defaults.size>0) this.cacheElementAttribsDefaults.set(element,defaults);
		return defaults;
	}
	
	/**
	 * Get attribute options with defaults merged in.
	 * 
	 * @param {HTMLElement} element The element
	 * @param {scopeElementAttribDefaults} attrib The attribute object
	 * @param {boolean} [useCache=true] Use cached results
	 * @param {boolean} [checkConnected=true] Check if element is connected
	 * @returns {Map<string,scopeElementAttribOptionDefaults>} Merged options map
	 */
	elementAttribOptionsWithDefaults(element,attrib,useCache=true,checkConnected=true){
		let { nameKey, nameParts, options } = attrib;
		if(nameParts[0]!=='default'){
			let defaultOptions = this.elementFindDefaults(element,useCache,checkConnected);
			if(defaultOptions?.get(nameKey)?.options?.size>0) return new Map([...defaultOptions.get(nameKey).options,...options]);
		}
		return options;
	}
	
	/**
	 * Get attribute's value, with fallback to other option values.
	 * 
	 * @param {scopeElementAttribDefaults} attrib The attribute object
	 * @param {Array<string>|Set<string>|null} [whitelist] Whitelist of option keys/names
	 * @param {boolean} [updateOption=true] Update the fallback option's value to '' (consume)
	 * @param {boolean} [updateAttrib=true] Update attribute with fallback value
	 * @returns {string|null} The fallback value
	 */
	elementAttribFallbackOptionValue(attrib,whitelist=null,updateOption=true,updateAttrib=true){
		let { options, attribute, value } = attrib;
		if(whitelist instanceof Array) whitelist = new Set(whitelist);
		for(let [optionKey,opt] of options){
			if(!whitelist || whitelist?.has?.(optionKey)){
				if(!opt.isDefault && opt.value?.length>0){
					attribute = opt.attribute;
					value = opt.value;
					if(updateOption) opt.value = '';
				}
			}
		}
		if(updateAttrib){
			attrib.attribute = attribute;
			attrib.value = value;
		}
		return value;
	}
	
	/**
	 * Parse an attribute option used mostly by plugins.
	 * 
	 * @param {HTMLElement} element The element
	 * @param {Map<string,scopeElementAttribOptionDefaults>} attribOpts The attribute options map
	 * @param {string} optName The option key/name ($attr:foo-bar becomes 'foo bar')
	 * @param {object|any} [parseOptions] Options for parsing, default (default value), emptyTrue (treat empty as true), runExp (run the expression straight away)
	 * @returns {{value:any, raw:string|null, attribOption:scopeElementAttribOptionDefaults|null, isDefault:boolean}} Parsed option result
	 */
	elementAttribParseOption(element,attribOpts,optName,parseOptions={}){
		parseOptions = { __proto__:null, default:null, emptyTrue:false, runExp:false, ...parseOptions };
		let optValue = parseOptions.default, opt = attribOpts.get(optName), isDefault = opt?.isDefault;
		if(parseOptions.emptyTrue && (opt?.value==='' || opt?.value===null)) optValue = true;
		else if(!parseOptions.runExp && opt?.value?.length>0) optValue = opt.value;
		else if(parseOptions.runExp && opt?.value?.length>0){
			let { result } = this.elementExecExp(this.elementScopeCtrl(element),opt.value,{ $attribute:opt.attribute },{ silentHas:true, useReturn:true });
			if(typeof result!==void 0) optValue = result;
		}
		return { value:optValue, raw:opt?.value, attribOption:opt, isDefault };
	}
	
	// New Scope Controller
	
	/**
	 * Create a new scopeElementController for an element.
	 * 
	 * @param {HTMLElement} element The element
	 * @param {scopeBase|object|null} [newScope] The new or existing scopeController
	 * @param {scopeController} [parentScopeCtrl] The parent scopeController
	 * @param {boolean} [insertCache=true] Insert into scopeElementController cache
	 * @returns {scopeElementController} The new scopeElementController
	 */
	elementNewScopeCtrl(element,newScope=void 0,parentScopeCtrl=this.scopeCtrl,insertCache=true){
		if(parentScopeCtrl instanceof scopeElementController) parentScopeCtrl = parentScopeCtrl.ctrl;
		let scopeCtrl = new scopeController(newScope,parentScopeCtrl.eventTarget,parentScopeCtrl,false,this);
		let elementScopeCtrl = new scopeElementController(element,null,scopeCtrl);
		if(insertCache) this.cacheElementScopeCtrls.set(element,elementScopeCtrl);
		return elementScopeCtrl;
	}
	
	/**
	 * Create a new isolated scopeController for an element.
	 * 
	 * @param {HTMLElement} element The element
	 * @param {scopeBase|object|null} [newScope] The new or existing scopeController
	 * @param {scopeController} [parentScopeCtrl] The parent scopeController
	 * @param {boolean} [insertCache=true] Insert into scopeElementController cache
	 * @returns {scopeElementController} The new scopeElementController
	 */
	elementNewIsolatedScopeCtrl(element,newScope=void 0,parentScopeCtrl=this.scopeCtrl,insertCache=true){
		if(parentScopeCtrl instanceof scopeElementController) parentScopeCtrl = parentScopeCtrl.ctrl;
		let scopeCtrl = new scopeController(newScope,null,parentScopeCtrl,true,this);
		let elementScopeCtrl = new scopeElementController(element,null,scopeCtrl);
		if(insertCache) this.cacheElementScopeCtrls.set(element,elementScopeCtrl);
		return elementScopeCtrl;
	}
	
	/**
	 * This creates an alias to a different element, so any scopeElementController lookups on this new element, will return the scopeElementController for the original element.
	 * 
	 * Useful for DOM element swapping ($if:dom for example).
	 * It also aliases element extra scopes & element isolated scopes.
	 * 
	 * @param {HTMLElement} toElement The new element to set alias for
	 * @param {HTMLElement} fromElement The original element to alias from
	 */
	elementScopeSetAlias(toElement,fromElement){
		// Alias element scopes: add fromElement to toElement's extra scope list (so variable resolution walks to fromElement)
		let toScopeList = this.elementExtraScopes.get(toElement);
		if(!toScopeList) this.elementExtraScopes.set(toElement,[fromElement]);
		else if(toScopeList.indexOf(fromElement)===-1) toScopeList.push(fromElement);
		// Propagate isolation: if fromElement is isolated, make toElement isolated too (prevents ancestor scope leakage)
		let fromIsolated = this.elementIsolatedScopes.has(fromElement);
		let toIsolated = this.elementIsolatedScopes.has(toElement);
		if(fromIsolated && !toIsolated) this.elementIsolatedScopes.add(toElement);
		// Scope controller: if toElement has no controller yet, create one that delegates to fromElement's controller
		let fromScopeCtrl = this.cacheElementScopeCtrls.get(fromElement);
		let toScopeCtrl = this.cacheElementScopeCtrls.has(toElement);
		if(fromScopeCtrl && !toScopeCtrl){
			let eCtrl = new scopeElementController(toElement,void 0,fromScopeCtrl);
			this.cacheElementScopeCtrls.set(toElement,eCtrl);
		}
	}
	
	/**
	 * Create or re-use scopeElementController for this element.
	 * 
	 * @param {HTMLElement} element The element to create a scopeElementController for
	 * @param {boolean} [useCache=true] Use cached scopeElementController
	 * @param {boolean} [findParent=true] Include parent controller for scopeElementController
	 * @param {scopeBase|object|null} [newScope] Scope passed to scopeElementController
	 * @returns {scopeElementController} The new or existing scopeElementController
	 */
	elementScopeCtrl(element,useCache=true,findParent=true,newScope=null){
		if(useCache && this.cacheElementScopeCtrls.has(element)) return this.cacheElementScopeCtrls.get(element);
		let parentCtrl = findParent ? this.elementFindParentScopeCtrl(element) : null;
		if(parentCtrl && parentCtrl.element===element) return parentCtrl;
		if(!parentCtrl && findParent) parentCtrl = this.scopeCtrl;
		let ctrl = new scopeElementController(element,newScope,parentCtrl);
		if(useCache) this.cacheElementScopeCtrls.set(element,ctrl);
		return ctrl;
	}
	
	/**
	 * Find the closest parent scopeElementController for an element.
	 * 
	 * @param {HTMLElement} element The element
	 * @returns {scopeElementController|null} The parent scope controller or null
	 */
	elementFindParentScopeCtrl(element){
		for(let e=element; e; e=e.parentNode){
			if(!this.cacheConnectedNodes.has(e) && element.nodeType!==textNodeType) return;
			if(this.cacheElementScopeCtrls.has(e)) return this.cacheElementScopeCtrls.get(e);
		}
	}
	
	/**
	 * Execute an expression on an element via scopeElementController.
	 * 
	 * @param {scopeElementController} elementScopeCtrl The scopeElementController
	 * @param {string} expression The expression to execute
	 * @param {object|null} [extra=null] Extra scopes (handy for plugins)
	 * @param {object} [options] execExpression options
	 * @returns {execExpResult} execExpression result (runFn + getScopes + setScopes + proxy)
	 */
	elementExecExp(elementScopeCtrl,expression,extra=null,options={}){
		let extraScopes = extra?[extra]:[], elementScopes = this.getElementScopes(elementScopeCtrl.element);
		let { globalContext, documentContext, signalProxyAll } = this.options;
		options = { __proto__:null, globalsHide:!globalContext, hideDocument:!documentContext, useSignalProxy:!!signalProxyAll, ...options };
		return elementScopeCtrl.execElementExpression(expression,extraScopes,elementScopes,options);
	}
	
	/**
	 * Get all element extra scopes for an element.
	 * 
	 * @param {HTMLElement} element The element
	 * @param {Array<object>} [eScopes] Accumulator array (internal use)
	 * @returns {Array<object>} Array of [element, scopesArray] pairs
	 */
	getElementScopes(element,eScopes=[]){
		for(let e=element; e; e=e.parentNode){
			let isolated = this.elementIsolatedScopes.has(e) ? e : null;
			if(this.elementExtraScopes.has(e)) eScopes.push([e,this.resolveElementScopes(e,isolated)]);
			if(isolated) break;
		}
		return eScopes;
	}
	
	/**
	 * Resolve element scopes recursively (used by getElementScopes).
	 * 
	 * @param {HTMLElement} key The key/element
	 * @param {HTMLElement|null} [isolated=null] The isolated element
	 * @param {Set<HTMLElement>} [uniqueKeys] Set of unique keys to prevent recursion
	 * @param {Array<object>} [list] Internal accumulator list
	 * @returns {Array<object>} Resolved scopes list
	 */
	resolveElementScopes(key,isolated=null,uniqueKeys=new Set([key]),list=[]){
		let arr = this.elementExtraScopes.get(key), isolatedParent = isolated?.parentNode;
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
				if(!this.elementExtraScopes.has(item)) continue;
				uniqueKeys.add(item);
				// Tail-recursive flatten
				list = list.concat(this.resolveElementScopes(item,isolated,uniqueKeys));
			}
			// Item is already a non-element scope object - use directly
			else list.push(item);
		}
		return list;
	}
	
	// Handle connect & disconnect
	
	/**
	 * Register an event listener to be removed on disconnect.
	 * Any event listeners related to an element, should call this to cleanup after itself.
	 * 
	 * @param {HTMLElement} element The element
	 * @param {Function} removeListener The function to remove the listener
	 */
	registerElementRelatedEvent(element,removeListener){
		let map = this.elementRelatedEventListeners;
		if(!map.has(element)) map.set(element,new Set());
		map.get(element).add(removeListener);
	}
	
	/**
	 * Remove event listeners related to the element.
	 * 
	 * @param {HTMLElement} element The element
	 */
	removeElementRelatedEvents(element){
		let map = this.elementRelatedEventListeners;
		if(map.has(element)){
			let set = Array.from(map.get(element)).reverse();
			for(let removeListener of set) try{ removeListener(); } catch(err){ console.error(err); }
			map.delete(element);
		}
	}
	
	/**
	 * Gets signal for given key/variable expression. If it doesnt exist, it creates one.
	 * Useful for making sure a variable exists, to be usable elsewhere.
	 * 
	 * @param {Element} element Element for elementScopeController instance
	 * @param {string} key Expression (scope variable name)
	 * @returns {object} { signal, expFn } expFn is an expression function that returns the expression's result.
	 */
	ensureExpressionSignal(element,key){
		let elementScopeCtrl = this.elementScopeCtrl(element);
		let { runFn:expFn } = this.elementExecExp(elementScopeCtrl,`${key}`,null,{ __proto__:null, run:false, useReturn:true, useSignalProxy:true, returnSignals:true });
		let signal = resolveSignal(expFn(),null,true);
		if(!signal){
			signal = this.scopeCtrl.signalCtrl.createSignal();
			let { runFn } = this.elementExecExp(elementScopeCtrl,`${key}=$$signal`,null,{ __proto__:null, run:false, useReturn:true, useSignalProxy:true, returnSignals:true, argument:'$$signal' });
			let result = runFn(signal);
			if(result!==signal) signal = null;
		}
		signal.record();
		return { signal, expFn };
	}
	
	/**
	 * Trigger connect for an element - handles all attribute processing.
	 * 
	 * @param {HTMLElement} element The element being connected
	 */
	triggerElementConnect(element){
		let attribs = this.elementAttribs(element);
		if(!attribs || attribs.size===0) return;
		let elementScopeCtrl = this.elementScopeCtrl(element);
		// Handle built-in attributes
		let pass = this.builtinAttribs.onConnect(element,attribs,elementScopeCtrl);
		if(pass===false) return;
		// Run plugins onConnect
		this.pluginsOnConnect(new pluginOnElementPlug(this,element,elementScopeCtrl,attribs));
	}
	
	/**
	 * Trigger disconnect for an element - handles cleanup.
	 * 
	 * @param {HTMLElement} element The element being disconnected
	 */
	triggerElementDisconnect(element){
		if(!this.cacheConnectedNodes.has(element)) return;
		let attribs = this.elementAttribs(element,true,false);
		if(!attribs || attribs.size===0) return;
		let elementScopeCtrl = this.elementScopeCtrl(element);
		// Handle built-in attributes
		let pass = this.builtinAttribs.onDisconnect(element,attribs,elementScopeCtrl);
		if(pass===false) return;
		// Run plugins onDisconnect
		this.pluginsOnDisconnect(new pluginOnElementPlug(this,element,elementScopeCtrl,attribs));
	}
	
	/**
	 * Cleanup disconnected element caches and listeners.
	 * 
	 * @param {WeakKey} element The element to cleanup
	 * @param {boolean} [completely=false] Clear connected nodes cache & pending connect nodes
	 */
	cleanupDisconnected(element,completely=false){
		if(this.cacheElementAttribs.has(element)) this.cacheElementAttribs.delete(element);
		if(this.cacheElementAttribsDefaults.has(element)) this.cacheElementAttribsDefaults.delete(element);
		if(this.cacheElementScopeCtrls.has(element)) this.cacheElementScopeCtrls.delete(element);
		if(this.elementExtraScopes.has(element)) this.elementExtraScopes.delete(element);
		if(this.elementIsolatedScopes.has(element)) this.elementIsolatedScopes.delete(element);
		if(this.elementSources.has(element)) this.elementSources.delete(element);
		this.removeElementRelatedEvents(element);
		this.eventRegistry.remove(element);
		if(completely){
			this.cacheConnectedNodes.delete(element);
			this.pendingConnectNodes.delete(element);
		}
	}
	
	// Plugins & Middleware
	
	/**
	 * @typedef pluginTemplate
	 * @property {Function} onConnect Callback for when an element is connected
	 * @property {Function} onDisconnect Callback for when an element is disconnected
	 * @property {Function} onPluginAdd Callback for when a plugin is added
	 * @property {Function} onExpression Callback for when an expression is being built
	 */
	
	/**
	 * Add a plugin to this instance.
	 *
	 * Registers a plugin and binds its lifecycle hooks to the plugin system.
	 * If late plugin adding is disabled, an error is thrown.
	 * 
	 * @param {pluginTemplate|Function} plugin Plugin object or constructor function
	 * @throws {Error} If late plugin adding is disabled
	 * @returns {boolean} True if plugin was added successfully
	 */
	pluginAdd(plugin){
		if(!this.options.allowLatePlugins) throw console.log(this.options), new Error("ScopeDom: late plugin adding is disabled, due to instance { allowLatePlugins:false }");
		let plugins=this.plugins, register=plugins.register;
		if(register.has(plugin)) return true;
		register.add(plugin);
		if(typeof plugin==='function' && plugin?.prototype?.constructor){ plugin=new plugin(ScopeDom,this); register.add(plugin); }
		// Methods
		if(plugin.onConnect) plugins.onConnect.add(plugin.onConnect.bind(plugin));
		if(plugin.onDisconnect) plugins.onDisconnect.add(plugin.onDisconnect.bind(plugin));
		if(plugin.onPluginAdd) plugins.onPluginAdd.add(plugin.onPluginAdd.bind(plugin));
		if(plugin.onExpression) plugins.onExpression.add(plugin.onExpression.bind(plugin));
		// Late Connect
		if(plugins.init && plugin.onConnect && this.mainElement!==null) this.latePluginAdd_runConnect(plugin,this.mainElement,true);
		// onPluginAdd Method
		this.pluginsOnPluginAdd(plugin);
		return true;
	}
	
	/**
	 * Initialize all plugins for this instance.
	 * 
	 * Loads all post-main plugins and registers them with the plugin system.
	 * 
	 * @throws {Error} If late plugin adding is disabled
	 */
	initPlugins(){
		if(this.plugins.init) return;
		if(!this.options.allowLatePlugins) throw console.log(this.options), new Error("ScopeDom: late plugin adding is disabled, due to instance { allowLatePlugins:false }");
		for(let plugin of pluginsPostMain||Object.values(window.ScopeDomPlugins||[])||[]) this.pluginAdd(plugin);
		this.plugins.init=true;
	}
	
	/**
	 * Trigger all onConnect plugin callbacks.
	 * 
	 * Iterates through all registered plugins and executes onConnect with the provided pluginOnElementPlug object.
	 * 
	 * @param {pluginOnElementPlug} plugObj The pluginOnElementPlug object containing element and scope information
	 */
	pluginsOnConnect(plugObj){
		for(let pluginOnConnect of this.plugins.onConnect) try{ pluginOnConnect(plugObj); }catch(err){ console.error(err); }
	}
	
	/**
	 * Trigger all onDisconnect plugin callbacks.
	 * 
	 * Iterates through all registered plugins and executes onDisconnect with the provided pluginOnElementPlug object.
	 * 
	 * @param {pluginOnElementPlug} plugObj The pluginOnElementPlug object containing element and scope information
	 */
	pluginsOnDisconnect(plugObj){
		for(let pluginOnDisconnect of this.plugins.onDisconnect) try{ pluginOnDisconnect(plugObj); }catch(err){ console.error(err); }
	}
	
	/**
	 * Trigger all onPluginAdd plugin callbacks.
	 *
	 * Iterates through all registered plugins and executes onPluginAdd with the provided pluginOnElementPlug object.
	 *
	 * @param {pluginOnElementPlug} plugObj The pluginOnElementPlug object containing element and scope information
	 */
	pluginsOnPluginAdd(plugObj){
		for(let pluginOnPluginAdd of this.plugins.onPluginAdd) try{ pluginOnPluginAdd(plugObj); }catch(err){ console.error(err); }
	}
	
	/**
	 * Trigger all onExpression plugin callbacks.
	 * 
	 * Iterates through all registered plugins and executes onExpression with the provided pluginOnElementExpression object.
	 * 
	 * @param {pluginOnElementExpression} expObj The pluginOnElementExpression object containing expression & scope information
	 */
	pluginsOnElementExpression(expObj){
		for(let pluginOnExpression of this.plugins.onExpression) try{ pluginOnExpression(expObj); }catch(err){ console.error(err); }
	}
	
	/**
	 * Run onConnect for a late-added plugin on existing elements.
	 * 
	 * Recursively processes the DOM tree starting at given element, and executes onConnect with element & all children.
	 * 
	 * @param {{ onConnect:Function }} plugin The plugin with onConnect method
	 * @param {HTMLElement} element The element to run connect on
	 * @param {boolean} [act=true] Run onConnect for this plugin
	 * @param {Set} [list] Internal accumulator list for tracking elements
	 */
	latePluginAdd_runConnect(plugin,element,act=true,list=new Set()){
		if(!plugin || !this.plugins.init || !this.cacheConnectedNodes.has(element)) return;
		list.add(element);
		if(element.childNodes) for(let e of Array.from(element.childNodes)) this.latePluginAdd_runConnect(plugin,e,false,list);
		if(act && plugin.onConnect){
			let onConnect = plugin.onConnect.bind(plugin);
			for(let e of list){
				if(!e.isConnected) continue;
				let attribs = this.elementAttribs(e);
				if(!attribs || attribs.size===0) continue;
				try{ onConnect(new pluginOnElementPlug(this,e,this.elementScopeCtrl(e),attribs)); }catch(err){ console.error(err); }
			}
		}
	}
	
}

/**
 * Object passed to onConnect, onDisconnect and onPluginAdd for plugins.
 * 
 * This class provides context information to plugin lifecycle callbacks,
 * including the ScopeDom instance, element, scope controller, and ScopeDom attributes.
 * 
 * @class pluginOnElementPlug
 */
class pluginOnElementPlug {
	
	/** @type {ScopeDom} The ScopeDom instance */
	instance = null;
	/** @type {HTMLElement} The DOM element */
	element = null;
	/** @type {scopeElementController} The scopeElementController for the element */
	elementScopeCtrl = null;
	/** @type {Map<string,scopeElementAttribDefaults>} ScopeDom attributes object */
	attribs = null;
	
	/**
	 * @constructor
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The DOM element
	 * @param {scopeElementController} elementScopeCtrl The scopeElementController for the element
	 * @param {Map<string,scopeElementAttribDefaults>} attribs ScopeDom attributes object
	 */
	constructor(instance,element,elementScopeCtrl,attribs){
		this.instance = instance;
		this.element = element;
		this.elementScopeCtrl = elementScopeCtrl;
		this.attribs = attribs;
	}
	
}

/**
 * Object passed to onExpression for plugins.
 * 
 * This class provides context information to plugin expression callbacks,
 * including the ScopeDom instance, element, scope controller, and expression object.
 * 
 * @class pluginOnElementExpression
 */
class pluginOnElementExpression {
	
	/** @type {ScopeDom} The ScopeDom instance */
	instance = null;
	/** @type {HTMLElement} The DOM element */
	element = null;
	/** @type {scopeElementController} The scopeElementController for the element */
	elementScopeCtrl = null;
	/** @type {object} The ScopeDom expression object { expression, mainScopes, otherScopes, options } */
	expressionObj = null;
	
	/**
	 * @constructor
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The DOM element
	 * @param {scopeElementController} elementScopeCtrl The scopeElementController for the element
	 * @param {object} expObj The ScopeDom expression object
	 * @param {string} expObj.expression Raw expression as a string. Modify this.
	 * @param {Set} expObj.mainScopes List of main scopes to pass into the expression builder
	 * @param {Set} expObj.otherScopes List of other scopes to pass into the expression builder
	 * @param {execExp.execExpOptions|object|null} expObj.options Execution options
	 */
	constructor(instance,element,elementScopeCtrl,expObj){
		this.instance = instance;
		this.element = element;
		this.elementScopeCtrl = elementScopeCtrl;
		this.expressionObj = expObj;
	}
	
}

/**
 * Attach shared core classes and utilities as static members on ScopeDom.
 * 
 * This exposes all internal classes and shared utilities as static properties on the ScopeDom
 * class so they can be used as `ScopeDom.timing`, `ScopeDom.signalController`, etc. without
 * direct import. Each member is either a utility function, a core class, or an internal helper.
 * 
 * Utilities: regexMatchAll, regexExec, regexTest, setAttribute, setUnion
 * Timing: timing (three-layer batch scheduler)
 * Scope system: scopeInstance, scopeBase, scopeController, scopeElementContext, scopeElementController
 * Expression system: execExpression, execExpressionProxy
 * Signal system: signalController, signalObserver, signalProxy, signalInstance, resolveSignal
 * Event registry: eventRegistry
 * Plug-in info classes: pluginOnElementPlug, pluginOnElementExpression
 */
Object.assign(ScopeDom,{
	regexMatchAll, regexExec, regexTest,
	setAttribute, setUnion,
	timing,
	scopeInstance,
	scopeBase,
	execExpression,
	execExpressionProxy,
	signalController,
	signalObserver,
	signalProxy,
	signalInstance,
	resolveSignal,
	scopeController,
	scopeElementContext,
	scopeElementController,
	eventRegistry,
	pluginOnElementPlug,
	pluginOnElementExpression,
});

ScopeDom.setupScriptTag();

for(let k in ScopeDom) Object.seal(ScopeDom[k]);

DEV: { ScopeDom.debugger = null; }

Object.seal(ScopeDom);

export { ScopeDom as default }

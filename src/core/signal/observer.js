
import {
	noopFn, noopAsyncFn, setUnion, disposeSymbol, isPromise,
	microtaskCache, mtCacheGetDefinedProperty, mtCacheDefineProperty, mtCacheGetPrototypeOf, mtCacheSetPrototypeOf,
	regexMatchAll, regexExec, regexTest, regexMatchAllFirstGroup,
	elementNodeType, commentNodeType, textNodeType,
	getPrototypeOf, getOwnPropertyDescriptor, defineProperty, hasOwn,
	objectProto, nodeProto, elementProto, functionProto, functionAsyncProto, nativeProtos, nativeConstructors,
	isNative, scopeAllowed, defineWeakRef,
	setAttribute, eventRegistry,
} from "../utils.js";
import {
	timing,
} from "../timing.js";
import {
	execExpression, execExpressionProxy,
} from "../exec.js";
import {
	scopeInstance, scopeBase, scopeControllerContext, scopeController, scopeElementContext, scopeElementController,
} from "../scope.js";

import { signalController } from "./signal-ctrl.js";
import { signalInstance, signalSymb } from "./instance.js";
import { signalProxy, resolveSignal } from "./proxy.js";

/**
 * Signal Observer - the dependency tracker of the reactive signal system.
 * 
 * A signal observer records which signals it depends on when in "recording mode" and
 * executes deferred registered listeners when any of those signals changes. Observers are
 * the bridge between signal changes and reactive computation - a signal changing triggers
 * the observer via {@link signalController.triggerChange}, and the observer's listeners
 * (connected to computed signals) then re-evaluate the dependency graph.
 * 
 * The flags (`isRecording` & `isChanging`) implement batching and re-entry prevention:
 * - `isRecording`: When true, observers are recording for dependencies.
 * - `isChanging`: When true, listeners are currently executing; prevents re-entrant
 *   recursion when a listener itself triggers a change.
 * 
 * @see {@link signalController} - Signal Controller for managing signals and observers
 * @see {@link signalInstance} - Signal Instance that represents a reactive signal value
 * @see {@link signalProxy} - Signal Proxy for deep reactivity for objects with automatic signal tracking
 * 
 * @property {signalController} ctrl - The parent signal controller that manages this observer's lifecycle and notification callbacks
 * @property {WeakSet<signalInstance>} signals - WeakSet of signals this observer depends on (recorded during recording mode)
 * @property {WeakSet<signalInstance>} signalsIgnore - WeakSet of signals to ignore during recording (eg, the signal being computed, to avoid self-dependency)
 * @property {Array<Function>} listeners - Array of listener callbacks invoked when dependent signals change; each called with `( observer, [ [ signal, oldValue, newValue ], ... ] )`
 * @property {boolean} isChanging - Change notification listeners are currently executing (prevents re-entrant recursion)
 * @property {boolean} isRecording - Observer is currently in recording mode, tracking signal dependencies
 * @class signalObserver
 */
export class signalObserver {
	
	ctrl = null;
	signals = null;
	signalsIgnore = null;
	listeners = null;
	isRecording = false;
	isChanging = false;
	
	#changes;
	#changesBySignal;
	
	/**
	 * Constructs a new signalObserver, with a reference to the parent signal controller.
	 * 
	 * @param {signalController} signalCtrl The parent signal controller that manages this observer
	 */
	constructor(signalCtrl,options={}){
		// options = { __proto__:null, ...options };
		this.ctrl = signalCtrl;
		this.signals = new WeakSet();
		this.signalsIgnore = new WeakSet();
		this.listeners = [];
		this.isRecording = false;
		this.isChanging = false;
		this.#changes = [];
		this.#changesBySignal = new Map();
		DEV: { this.ctrl.debugger?.signalObserverCreated(this); }
	}
	
	/**
	 * Checks if the observer depends on a specific signal.
	 * 
	 * @param {signalInstance} signal The signal to check
	 * @returns {boolean} True if the observer depends on the signal
	 */
	hasSignal(signal){ return this.signals.has(signal); }
	
	/**
	 * Records a signal as a dependency of this observer.
	 * 
	 * Only records if the signal is not in `signalsIgnore`. Duplicate entries in `signals`
	 * are prevented automatically by WeakSet's idempotent `add`, so no own-membership check is needed. This respects ignored signals during recording mode.
	 * 
	 * @param {signalInstance} signal The signal to record as a dependency
	 */
	recordSignal(signal){
		if(this.signalsIgnore.has(signal)) return;
		DEV: { this.ctrl.debugger?.signalObserverRecordSignal(this,signal); }
		this.signals.add(signal);
	}
	
	/**
	 * Triggers change notifications to all registered listeners.
	 * 
	 * Listeners are invoked with an array of all stored changes: `( observer, [ [ signal, oldValue, newValue ], ... ] )`
	 * 
	 * Notifications are always deferred via {@link timing.deferTask}, rather than fired synchronously, which lets multiple changes be batched together.
	 * 
	 * The `isRecording`, and `isChanging` flags gate this call; see the class-level description for their full meaning.
	 * Except if both `isChanging` and `coalesce` are true, the changed newValue is updated.
	 * 
	 * @see {@link #callObserverListeners}
	 * 
	 * @param {signalInstance} signal The signal that changed
	 * @param {any} oldValue The previous value before the change
	 * @param {any} newValue The new value after the change
	 * @param {boolean} coalesce True for multiple changes to coalesce into first oldValue + last newValue
	 */
	triggerChange(signal,oldValue,newValue,coalesce){
		if(this.isRecording || (this.isChanging && !coalesce)) return;
		DEV: { this.ctrl.debugger?.signalObserverTriggerChange(this,signal,oldValue,newValue,coalesce); }
		let deferTask = false, store = !coalesce;
		// Coalesce Change
		if(coalesce){
			if(this.#changesBySignal.has(signal)) this.#changesBySignal.get(signal)[2] = newValue;
			else store = true;
		}
		// Store Change
		if(store && !this.isChanging){
			if(this.#changes.length===0) deferTask = true;
			let item = [signal,oldValue,newValue];
			this.#changesBySignal.set(signal,item);
			this.#changes.push(item);
		}
		// Defer callObserverListeners
		if(deferTask) timing.deferTask(this.#callObserverListenersBound);
	}
	
	#callObserverListenersBound = this.#callObserverListeners.bind(this);
	
	/**
	 * Call observer listeners with stored changes.
	 * 
	 * Used internally by {@link triggerChange}. This runs inside a deferred {@link timing.deferTask}.
	 * 
	 * Listeners are called with (observer, [ [ signal, oldValue, newValue ], ... ])
	 * 
	 * @private
	 */
	#callObserverListeners(){
		this.isChanging = true;
		let changesArr = this.#changes;
		this.#changes = [];
		this.#changesBySignal.clear();
		DEV: { this.ctrl.debugger?.signalObserverCallListeners(this,changesArr); }
		for(let listener of this.listeners){
			try{ listener(this,changesArr); } catch(err){ console.error(err); }
		}
		this.isChanging = false;
	}
	
	/**
	 * Starts recording signals for this observer.
	 * 
	 * When an observer is in "recording mode", it captures signal dependencies as they're accessed.
	 * Signal changes will not be triggered during a recording - only dependency tracking occurs.
	 * 
	 * @returns {boolean} True if recording was started, false if already recording
	 */
	startRecording(){
		if(this.isRecording) return false;
		DEV: { this.ctrl.debugger?.signalObserverRecordingStart(this); }
		this.isRecording = true;
		this.ctrl.startObserverRecording(this);
		return true;
	}
	
	/**
	 * Stops recording signals for this observer.
	 * 
	 * @returns {boolean} True if recording was stopped, false if not recording
	 */
	stopRecording(){
		if(!this.isRecording) return false;
		DEV: { this.ctrl.debugger?.signalObserverRecordingStop(this); }
		this.isRecording = false;
		this.ctrl.stopObserverRecording(this);
		return true;
	}
	
	/**
	 * Wraps a function to only execute within recording mode.
	 * 
	 * The returned wrapper starts recording before executing the wrapped function,
	 * then stops recording after execution completes. This ensures that any signals
	 * accessed during the function's execution are properly captured as dependencies.
	 * 
	 * @param {Function} fn Function to wrap in recording mode
	 * @returns {Function} Wrapped function that starts/stops recording around execution
	 */
	wrapRecorder(fn){
		return this.#signalObserverRecorder.bind(this,fn);
	}
	
	/**
	 * Run `fn` with recording mode started.
	 * 
	 * Starts recording before calling `fn`, stops after (if recording was actually started).
	 * Catches and logs errors from `fn` to prevent recording state corruption.
	 * 
	 * @param {Function} fn Callback to execute in recording mode
	 * @param {...*} args Arguments passed to `fn`
	 * @returns {any} Result of `fn`
	 */
	#signalObserverRecorder(fn,...args){
		let recording = this.startRecording();
		let result; try{ result=fn(...args); }catch(err){ console.error(err); }
		if(recording) this.stopRecording();
		return result;
	}
	
	/**
	 * Enables `using` keyword to automatically start/stop recording mode for a block of code.
	 * 
	 * Note: This is identical to {@link wrapRecorder}, without the function wrapper.
	 * 
	 * @example
	 * {
	 *   // Recording starts
	 *   using _ = observer.recordingScope();
	 *   // ... access/update signals
	 *   // Recording stops
	 * }
	 * 
	 * @see https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/using
	 * 
	 * @returns {object} A disposable object exposing `[disposeSymbol]` (which stops recording), consumed by the `using` keyword
	 */
	recordingScope(){
		this.startRecording();
		return { __proto__:null, [disposeSymbol]: this.stopRecording.bind(this) };
	}
	
	/**
	 * Adds a listener callback to the observer.
	 * 
	 * Returns a cleanup function that can be called to remove this specific listener.
	 * 
	 * @param {Function} fn Listener callback function (invoked as fn(observer, signal, oldValue, newValue))
	 * @returns {Function} A cleanup function that removes the listener when called
	 */
	addListener(fn){
		let idx = this.listeners.indexOf(fn);
		if(idx===-1) this.listeners.push(fn);
		DEV: { this.ctrl.debugger?.signalObserverListenerAdd(this,fn); }
		return this.removeListener.bind(this,fn);
	}
	
	/**
	 * Removes a listener callback from the observer.
	 * 
	 * @param {Function} fn Listener callback function to remove
	 */
	removeListener(fn){
		let idx = this.listeners.indexOf(fn);
		if(idx!==-1) this.listeners.splice(idx,1);
		DEV: { this.ctrl.debugger?.signalObserverListenerRemove(this,fn); }
	}
	
	/**
	 * Clears all listeners and signals, and removes the observer from the controller.
	 * This fully disposes of the observer's resources.
	 */
	clear(){
		this.clearListeners();
		this.clearSignals();
		DEV: { this.ctrl.debugger?.signalObserverClear(this); }
		this.ctrl.removeObserver(this,false);
	}
	
	/**
	 * Only clears listeners. Observer remains active in the controller.
	 * Use this when you want to remove all listeners without fully disposing the observer.
	 */
	clearListeners(){
		this.listeners.length = 0;
		DEV: { this.ctrl.debugger?.signalObserverListenersClear(this); }
	}
	
	/**
	 * Only clears signals. Observer remains active in the controller.
	 * Use this when you want to reset dependencies without fully disposing the observer.
	 * 
	 * Used internally by computed signals.
	 */
	clearSignals(){
		this.signals = new WeakSet();
		DEV: { this.ctrl.debugger?.signalObserverSignalsClear(this); }
	}
	
	[disposeSymbol] = signalObserver.prototype.clear;
}

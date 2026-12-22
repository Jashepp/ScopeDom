
// NOTE: This file & functionality ONLY exists within DEV builds

import {
	noopFn, noopAsyncFn, setUnion, disposeSymbol, isPromise, originalDefer,
	microtaskCache, mtCacheGetDefinedProperty, mtCacheDefineProperty, mtCacheGetPrototypeOf, mtCacheSetPrototypeOf,
	regexMatchAll, regexExec, regexTest, regexMatchAllFirstGroup,
	elementNodeType, commentNodeType, textNodeType,
	getPrototypeOf, getOwnPropertyDescriptor, defineProperty, hasOwn,
	objectProto, nodeProto, elementProto, functionProto, functionAsyncProto, nativeProtos, nativeConstructors,
	isNative, scopeAllowed, defineWeakRef, weakRefHandle,
	setAttribute, eventRegistry,
} from "./utils.js";
import {
	timing,
} from "./timing.js";
import {
	execExpression, execExpressionProxy,
} from "./exec.js";
import {
	signalController, signalObserver, signalProxy, signalInstance, resolveSignal, signalSymb,
} from "./signal.js";
import {
	spProxyMap, spTargetMap,
} from "./signal/proxy.js";
import {
	scopeInstance, scopeBase, scopeControllerContext, scopeController, scopeElementContext, scopeElementController,
} from "./scope.js";
import {
	builtinAttributes
} from "./attr-builtins.js";

export class devDebugger {
	
	static enabled = false;
	
	// Scope Controller
	// ...
	
	// Scope Element Controller
	// ...
	
	// Signal Controller
	static signalCtrlCreated(signalCtrl,scopeCtrl){}
	static signalCtrlRemoveObserver(ctrl,observer,clear){}
	static signalCtrlRecordStartObserver(ctrl,observer){}
	static signalCtrlRecordStopObserver(ctrl,observer){}
	static signalCtrlTriggerChange(ctrl,signal,oldValue,newValue){}
	static signalCtrlTriggerRecording(ctrl,signal){}
	static signalCtrlIsolateRecording(ctrl,fn){}
	static signalCtrlIsolatedCallback(ctrl,fn,args){}
	static signalCtrlIsolatedScope(ctrl){}
	static signalCtrlPreventUpdatesCall(ctrl,fn,args){}
	static signalCtrlPreventUpdatesScope(ctrl){}
	static signalCtrlPreventObserversCall(ctrl,fn,args){}
	static signalCtrlPreventObserversScope(ctrl){}
	static signalCtrlBatchStart(ctrl,batchStack){}
	static signalCtrlBatchEndMergeParent(ctrl,batchStack,currentMap){}
	static signalCtrlBatchEndCommit(ctrl,batchStack){}
	static signalCtrlCreateRecordSignal(ctrl,value,options){}
	static signalCtrlDefineSignal(ctrl,obj,prop,value,descriptor,useOriginal){}
	static signalCtrlCreateComputePushSignal(ctrl,fn,options){}
	static signalCtrlCreateComputePullSignal(ctrl,fn,options){}
	static signalCtrlCreateProxySignal(ctrl,value,signal,options){}
	static signalCtrlDefineProxySignal(ctrl,obj,prop,value,signal,silentFallback){}
	
	// Signal Observer
	static signalObserverCreated(observer){}
	static signalObserverRecordSignal(observer,signal){}
	static signalObserverTriggerChange(observer,signal,oldValue,newValue){}
	static signalObserverCallListeners(observer,signal,oldValue,newValue){}
	static signalObserverRecordingStart(observer){}
	static signalObserverRecordingStop(observer){}
	static signalObserverListenerAdd(observer,fn){}
	static signalObserverListenerRemove(observer,fn){}
	static signalObserverListenersClear(observer){}
	static signalObserverSignalsClear(observer){}
	static signalObserverClear(observer){}
	
	// Signal Instance
	static signalInstCreated(ctrl,signal,value,options){}
	static signalInstInvalidatePull(ctrl,signal){}
	static signalInstAddPullListener(ctrl,signal,fn){}
	static signalInstSubscribeListener(ctrl,signal,fn){}
	static signalInstTriggerRecord(ctrl,signal){}
	static signalInstTriggerChange(ctrl,signal,oldValue,newValue){}
	static signalInstGet(ctrl,signal,value){}
	static signalInstSet(ctrl,signal,oldValue,newValue){}
	
	// Signal Proxy
	// spProxyMap, spTargetMap - available via import
	static signalProxyCreated(ctrl,signal,stateObj,target,proxy){
		if(!devDebugger.enabled) return;
		// ...
	}
	static signalProxyResolveSignal(originalValue,signalObs,strict,value){}
	
}

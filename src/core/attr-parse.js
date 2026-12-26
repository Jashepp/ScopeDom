
import {
	regexMatchAll, regexExec, regexMatchAllFirstGroup,
	hasOwn,
} from "./utils.js";
import {
	handleElements,
} from "./scope/element-handle.js";

/**
 * Default values for scope element attributes.
 * Each parsed ScopeDom attribute (`$attr:` syntax) is stored in an object
 * of this default structure, with values overridden by the parsed attribute.
 * 
 * @typedef {object} scopeElementAttribDefaults
 */
export const scopeElementAttribDefaults = {
	__proto__:null,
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
export const scopeElementAttribOptionDefaults = {
	__proto__:null,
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
 * Attribute Parser - parses ScopeDom `$attr` attributes into attribute objects.
 * 
 * The parseAttributes class owns parsing of ScopeDom prefixed attributes and
 * their `:option` declarations into `scopeElementAttribDefaults` objects (with
 * defaults merged from parent elements). It is the source of attribute parsing
 * used by builtins and plugins.
 * 
 * Entry points:
 * - {@link parseAttributes.elementAttribs} - parse attribs into a nameKey->attrib Map
 * - {@link parseAttributes.elementFindDefaults} - find $default attribs by walking up the DOM
 * - {@link parseAttributes.elementAttribOptionsWithDefaults} - merge $default options into options
 * - {@link parseAttributes.elementAttribFallbackOptionValue} - resolve option fallback value
 * - {@link parseAttributes.elementAttribParseOption} - parse option (mostly for plugins)
 * 
 * @class parseAttributes
 */
export class parseAttributes {
	
	/**
	 * Find ScopeDom attributes for an element.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The element
	 * @param {boolean} [useCache=true] Use cached results
	 * @param {boolean} [checkConnected=true] Check if element is connected
	 * @returns {Map<string,scopeElementAttribDefaults>|null}
	 */
	static elementAttribs(instance,element,useCache=true,checkConnected=true){
		if(checkConnected && (!instance.cacheConnectedNodes.has(element) || !element.isConnected)) return null;
		if(useCache && instance.cacheElementAttribs.has(element)) return instance.cacheElementAttribs.get(element);
		let rawAttribs = element.attributes;
		if(!rawAttribs) return null;
		let attribs = new Map(), rawAliases = instance.options.attributeAliases||null, nkAliases = instance.options.attributeAliasNameKeys||null;
		for(let { name:aName, value } of rawAttribs){
			if(rawAliases && hasOwn(rawAliases,aName)) aName = rawAliases[aName];
			let optionsParts, [ _, prefix, nameFull, optionsFull ] = regexExec(aName,instance.options.attribRegexMatch) || [];
			if(optionsFull!==void 0 && optionsFull.length>0) optionsParts = regexMatchAllFirstGroup(optionsFull,instance.options.attribRegexOptions);
			if(nameFull===void 0 || nameFull.length===0) continue;
			let nameParts = regexMatchAllFirstGroup(nameFull,instance.options.attribRegexNameParts);
			if(nameParts.length<=0) continue;
			if(value?.length===0) value = null;
			let isDefault = nameParts[0]==='default';
			let nameKey = nameParts.join(' ');
			if(nkAliases && hasOwn(nkAliases,nameKey)) nameKey = nkAliases[nameKey];
			let attrib = attribs.get(nameKey);
			if(!attrib) attribs.set(nameKey,attrib={ __proto__:null, ...scopeElementAttribDefaults, isDefault, attribute:aName, nameKey, nameParts, value:null, options:new Map() });
			if(optionsParts!==void 0 && optionsParts.length>0){
				if(optionsParts.length>1){
					DEV: { if(value!==null && attrib.value!==null) console.warn(`ScopeDom: Ambiguous attribute \`${aName}\`, ignoring new value "${value}", keeping \`${nameFull}\` as "${attrib.value}"`); }
					if(attrib.value===null) attrib.value = value;
					value = null;
				}
				for(let opt of optionsParts){
					let optionParts = regexMatchAllFirstGroup(opt,instance.options.attribRegexOptionParts);
					let optionKey = optionParts.join(' ');
					attrib.options.set(optionKey,{ __proto__:null, ...scopeElementAttribOptionDefaults, isDefault, attribute:aName, nameKey:optionKey, optionParts, value });
				}
			}
			else {
				DEV: { if(attrib.value!==null) console.warn(`ScopeDom: Ambiguous attribute \`${attrib.attribute}\`, ignoring old value "${attrib.value}", using new value: "${value}"`); }
				attrib.value = value;
			}
		}
		if(useCache && attribs.size>0) instance.cacheElementAttribs.set(element,attribs);
		return attribs;
	}
	
	/**
	 * Find ScopeDom default attributes for an element by traversing up the DOM tree.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The element to find defaults for
	 * @param {boolean} [useCache=true] Use cached results
	 * @param {boolean} [checkConnected=true] Check if element is connected
	 * @returns {Map<string,scopeElementAttribDefaults>|null} Map of default attribute names to attribute objects
	 */
	static elementFindDefaults(instance,element,useCache=true,checkConnected=true){
		if(checkConnected && (!instance.cacheConnectedNodes.has(element) || !element.isConnected)) return null;
		if(useCache && instance.cacheElementAttribsDefaults.has(element)) return instance.cacheElementAttribsDefaults.get(element);
		let defaults = new Map(), nkAliases = instance.options.attributeAliasNameKeys||null;
		for(let e=element; e; e=e.parentNode){
			let attribs = parseAttributes.elementAttribs(instance,e,useCache,checkConnected);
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
		if(useCache && defaults.size>0) instance.cacheElementAttribsDefaults.set(element,defaults);
		return defaults;
	}
	
	/**
	 * Get attribute options with defaults merged in.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The element
	 * @param {scopeElementAttribDefaults} attrib The attribute object
	 * @param {boolean} [useCache=true] Use cached results
	 * @param {boolean} [checkConnected=true] Check if element is connected
	 * @returns {Map<string,scopeElementAttribOptionDefaults>} Merged options map
	 */
	static elementAttribOptionsWithDefaults(instance,element,attrib,useCache=true,checkConnected=true){
		let { nameKey, nameParts, options } = attrib;
		if(nameParts[0]!=='default'){
			let defaultOptions = parseAttributes.elementFindDefaults(instance,element,useCache,checkConnected);
			if(defaultOptions?.get(nameKey)?.options?.size>0) return new Map([...defaultOptions.get(nameKey).options,...options]);
		}
		return options;
	}
	
	/**
	 * Get attribute's value, with fallback to other option values.
	 * 
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {scopeElementAttribDefaults} attrib The attribute object
	 * @param {Array<string>|Set<string>|null} [whitelist] Whitelist of option keys/names
	 * @param {boolean} [updateOption=true] Update the fallback option's value to '' (consume)
	 * @param {boolean} [updateAttrib=true] Update attribute with fallback value
	 * @returns {string|null} The fallback value
	 */
	static elementAttribFallbackOptionValue(instance,attrib,whitelist=null,updateOption=true,updateAttrib=true){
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
	 * @param {ScopeDom} instance The ScopeDom instance
	 * @param {HTMLElement} element The element
	 * @param {Map<string,scopeElementAttribOptionDefaults>} attribOpts The attribute options map
	 * @param {string} optName The option key/name ($attr:foo-bar becomes 'foo bar')
	 * @param {object|any} [parseOptions] Options for parsing, default (default value), emptyTrue (treat empty as true), runExp (run the expression straight away)
	 * @returns {{value:any, raw:string|null, attribOption:scopeElementAttribOptionDefaults|null, isDefault:boolean}} Parsed option result
	 */
	static elementAttribParseOption(instance,element,attribOpts,optName,parseOptions={}){
		parseOptions = { __proto__:null, default:null, emptyTrue:false, runExp:false, ...parseOptions };
		let optValue = parseOptions.default, opt = attribOpts.get(optName), isDefault = opt?.isDefault;
		if(parseOptions.emptyTrue && (opt?.value==='' || opt?.value===null)) optValue = true;
		else if(!parseOptions.runExp && opt?.value?.length>0) optValue = opt.value;
		else if(parseOptions.runExp && opt?.value?.length>0){
			let { result } = handleElements.elementExecExp(instance,handleElements.elementScopeCtrl(instance,element),opt.value,{ $attribute:opt.attribute },{ silentHas:true, useReturn:true });
			if(typeof result!==void 0) optValue = result;
		}
		return { value:optValue, raw:opt?.value, attribOption:opt, isDefault };
	}
	
}

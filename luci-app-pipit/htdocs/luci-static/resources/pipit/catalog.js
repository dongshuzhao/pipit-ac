'use strict';
'require baseclass';
'require request';

const assetRoot = 'pipit/ap-catalog/';
const icons = new Set([
	'ceiling-rings', 'ceiling-round', 'ceiling-square', 'ceiling-wide', 'desktop-rods',
	'industrial-rail', 'outdoor-column', 'outdoor-panel', 'outdoor-rods', 'wall-blank',
	'wall-edge', 'wall-eight', 'wall-four', 'wall-one', 'wall-sheet', 'wall-two'
]);
let pending;

// Keep model boundaries intact. Do not search for a code inside arbitrary text.
function normalize(value) {
	return value.trim().toUpperCase().replace(/\s+/g, ' ')
		.replace(/\s*([-\/])\s*/g, '$1').replace(/-POEDC(?=$| |易展|标准版)/g, '-POE/DC');
}

// The two XAP1807GC listings use PoE/DC. Keep discovery identifiers
// intact for matching and device operations, even before catalog load.
function displayModel(value) {
	if (typeof value !== 'string') return '';
	return value.replace(/^(\s*(?:TL-)?XAP1807GC-)PoEDC(?=(?:\s*(?:易展(?:\s*Turbo)?版|标准版))?(?:\s+V\d+(?:\.\d+){0,2})?\s*$)/i,
		'$1PoE/DC');
}

// Static evidence only. Use the complete reported build, never an icon,
// family match or catalog edition. Do not override conflicting AP data.
const buildsWithoutTemplateEntry = [
	['TL-XAP1800GI-POE', '1.0', '1.0.9 Build 20211202 Rel.58279', 26701133],
	['TL-XAP1807GC-POE/DC', '1.0', '1.0.7 Build 20211202 Rel.60892', 1323088867],
	['TL-AP1200GI-POE', '3.0', '1.0.4 Build 20200812 Rel.43255', 1649372156]
];

function needsTemplateCheck(ap) {
	if (typeof ap.model !== 'string') return false;
	const model = normalize(ap.model);
	const caps = ap.capabilities;
	return buildsWithoutTemplateEntry.some(([name, revision, firmware, id]) =>
		model === name && ap.hardware === revision && ap.firmware === firmware &&
		(!caps || (caps.hardware === revision && caps.model_id === id)));
}

const editionSuffix = /\s*(易展\s*TURBO版|易展版|标准版)$/;
function identity(value) {
	return normalize(value).replace(/ V\d+(?:\.\d+){0,2}$/, '');
}

// An omitted power suffix or a related chassis can suggest an icon only.
// Group e.g. XAP1807GC and XAP3007GC by XAP + final digit + GC.
function shape(value) {
	const stem = value.replace(editionSuffix, '').replace(/^TL-/, '')
		.replace(/-(?:非标)?(?:POE(?:\/DC)?|DC|PD?|P\/D)$/, '');
	const parts = stem.match(/^([A-Z0-9]*AP)\d{2,4}(\d-?[A-Z]+\d?)$/);
	return parts && {stem, family:parts[1] + ':' + parts[2]};
}

function createIndex(data) {
	if (data?.schema_version !== 1 || data.profile !== 'pipit-display-v1' ||
		!Array.isArray(data.products) || !data.lookup || typeof data.lookup !== 'object')
		return null;
	const products = new Map(data.products.map(p => [p.id, p]));
	const listings = new Map(), lookup = new Map(), stems = new Map(), families = new Map();
	for (const [model, ids] of Object.entries(data.lookup)) {
		const key = normalize(model);
		lookup.set(key, [...(lookup.get(key) || []), ...ids]);
	}
	for (const p of products.values()) {
		const key = normalize(p.listing);
		const matches = listings.get(key) || [];
		matches.push(p);
		listings.set(key, matches);
		const group = shape(normalize(p.model));
		if (!group) continue;
		const {stem, family} = group;
		const icon = !p.id_conflict && icons.has(p.icon) ? p.icon : null;
		stems.set(stem, stems.has(stem) && stems.get(stem) !== icon ? null : icon);
		const peers = families.get(family) || new Set();
		peers.add(stem);
		families.set(family, peers);
	}
	return {products, listings, lookup, stems, families};
}

const editionNames = new Map([['标准版','standard'], ['易展版','mesh'], ['易展Turbo版','turbo']]);
function edition(product) {
	if (/易展\s*Turbo版/i.test(product.listing)) return 'turbo';
	if (product.yizhan?.in_title === true) return 'mesh';
	if (product.yizhan?.in_title === false) return 'standard';
	return null;
}

function common(products, read) {
	const values = products.map(read);
	const first = JSON.stringify(values[0]);
	return values.every(value => JSON.stringify(value) === first) ? values[0] : null;
}

function publishedRates(product) {
	return (product.wifi?.rates || []).filter(r => Number.isFinite(r.mbps) &&
		!r.country_code_qualified && !r.conflicting_mbps?.length)
		.map(r => ({band:r.band_mhz, radio:r.radio_index, mbps:r.mbps}));
}

function match(index, reportedModel) {
	if (!index || typeof reportedModel !== 'string') return null;
	const name = identity(reportedModel);
	const listingMatches = index.listings.get(name);
	const suffix = name.match(editionSuffix);
	const model = index.lookup.has(name) ? name :
		listingMatches?.length === 1 ? normalize(listingMatches[0].model) :
		suffix && name.slice(0, suffix.index);
	const candidateIds = index.lookup.get(model);
	if (!Array.isArray(candidateIds) || !candidateIds.length) return null;
	const candidates = candidateIds.map(id => index.products.get(id));
	if (candidates.some(p => !p || normalize(p.model) !== model)) return null;
	// Never use catalog page IDs, CAPWAP model IDs, or mesh capability flags
	// as evidence of edition. Only a full listing or explicit suffix can
	// narrow a model with multiple catalog entries.
	const requestedEdition = suffix && editionNames.get(suffix[1].replace(/\s+/g, '').replace(/turbo/i, 'Turbo'));
	const narrowed = listingMatches?.length === 1 ?
		candidates.filter(p => p === listingMatches[0]) :
		requestedEdition ? candidates.filter(p => edition(p) === requestedEdition) : candidates;
	const results = {candidateIds:[...candidateIds], selectedId:null};
	if (!narrowed.length || narrowed.some(p => p.id_conflict))
		return {...results, conflict:true};
	const rates = narrowed.map(publishedRates);
	const otherRates = rates.slice(1).map(entries => new Set(entries.map(r => JSON.stringify(r))));
	const icon = common(narrowed, p => p.icon);
	return {
		...results,
		selectedId:narrowed.length === 1 ? narrowed[0].id : null,
		icon:icons.has(icon) ? icon : null,
		edition:common(narrowed, edition),
		buttonListed:common(narrowed, p => p.yizhan?.button_listed === true),
		standard:common(narrowed, p => p.wifi?.primary_standard),
		marketingClass:common(narrowed, p => p.wifi?.rate_class),
		rates:rates[0].filter(r => otherRates.every(entries => entries.has(JSON.stringify(r)))),
		dimensions:common(narrowed, p => {
			const axes = [p.dimensions?.width_mm, p.dimensions?.height_mm, p.dimensions?.depth_mm];
			return axes.every(n => Number.isFinite(n) && n > 0) ? axes : null;
		}),
		ports:common(narrowed, p => (p.network_ports || []).map(g => ({
			kind:g.kind, count:g.count, position:g.position, speeds:g.speeds_mbps
		}))),
		power:common(narrowed, p => p.power?.standards)
	};
}

function iconFor(index, model) {
	if (!index || typeof model !== 'string') return null;
	const exact = match(index, model);
	if (exact) return exact.icon || null;
	const group = shape(identity(model));
	if (!group) return null;
	if (index.stems.has(group.stem)) return index.stems.get(group.stem);
	const peers = index.families.get(group.family);
	// Require two distinct models, not just two editions of the same AP.
	return peers?.size >= 2 ? common([...peers], stem => index.stems.get(stem)) : null;
}

return baseclass.extend({
	displayModel,
	needsTemplateCheck,
	iconFor,
	createIndex,
	match,
	iconPath(key) { return icons.has(key) ? assetRoot + 'icons/' + key + '.svg' : null; },
	load() {
		if (!pending)
			pending = request.get(L.resource(assetRoot + 'catalog.json'), {timeout:5000})
				.then(response => response.ok ? createIndex(response.json()) : null)
				.catch(() => null);
		return pending;
	}
});

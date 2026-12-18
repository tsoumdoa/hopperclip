import type { Component, ParsedGrasshopper } from "parser/src/types";

export type DefinitionIndex = {
	definition: ParsedGrasshopper;
	componentsByKey: Map<string, Component>;
	identityById: Map<string, string>;
	componentIds: string[];
	componentIdSet: Set<string>;
};

export function componentKey(component: Component): string {
	return component.instanceGuid || component.id;
}

export function indexDefinition(
	definition: ParsedGrasshopper
): DefinitionIndex {
	const components = Object.values(definition.components);
	const componentIds = components
		.map((component) => component.id)
		.sort((a, b) => b.length - a.length);

	return {
		definition,
		componentsByKey: new Map(
			components.map((component) => [componentKey(component), component])
		),
		identityById: new Map(
			components.map((component) => [component.id, componentKey(component)])
		),
		componentIds,
		componentIdSet: new Set(componentIds),
	};
}

export function resolveEndpointComponent(
	index: DefinitionIndex,
	endpoint: string
): string | undefined {
	if (index.componentIdSet.has(endpoint)) return endpoint;

	// Walk dot-delimited prefixes right-to-left so we find the longest matching
	// component ID in O(dots) instead of scanning every component ID.
	let dotIndex = endpoint.lastIndexOf(".");
	while (dotIndex > 0) {
		const candidate = endpoint.slice(0, dotIndex);
		if (index.componentIdSet.has(candidate)) return candidate;
		dotIndex = endpoint.lastIndexOf(".", dotIndex - 1);
	}

	return undefined;
}

export function endpointPortKey(
	endpoint: string,
	componentId: string
): string | undefined {
	return endpoint.startsWith(`${componentId}.`)
		? endpoint.slice(componentId.length + 1)
		: undefined;
}

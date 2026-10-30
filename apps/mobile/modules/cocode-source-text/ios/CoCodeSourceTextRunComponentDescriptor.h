#pragma once

#include "CoCodeSourceTextRunShadowNode.h"

#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>

namespace facebook::react {
using CoCodeSourceTextRunComponentDescriptor =
    ConcreteComponentDescriptor<CoCodeSourceTextRunShadowNode>;

void CoCodeSourceTextRunSpec_registerComponentDescriptorsFromCodegen(
    std::shared_ptr<const ComponentDescriptorProviderRegistry> registry);
} // namespace facebook::react

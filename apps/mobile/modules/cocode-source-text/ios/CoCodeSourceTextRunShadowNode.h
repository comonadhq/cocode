#pragma once

#include <react/renderer/components/CoCodeSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/CoCodeSourceTextSpec/Props.h>
#include <react/renderer/components/CoCodeSourceTextSpec/States.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>

namespace facebook::react {
extern const char CoCodeSourceTextRunComponentName[];

using CoCodeSourceTextRunShadowNode =
    ConcreteViewShadowNode<CoCodeSourceTextRunComponentName, CoCodeSourceTextRunProps,
                           CoCodeSourceTextRunEventEmitter, CoCodeSourceTextRunState>;
} // namespace facebook::react

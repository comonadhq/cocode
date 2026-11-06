#pragma once

#include "HybridCoCodeHighlightsSpec.hpp"

namespace margelo::nitro::cocodehighlights {

class HybridCoCodeHighlights : public HybridCoCodeHighlightsSpec {
public:
  HybridCoCodeHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::cocodehighlights

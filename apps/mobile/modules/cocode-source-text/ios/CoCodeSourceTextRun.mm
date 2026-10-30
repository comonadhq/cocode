#import "CoCodeSourceTextRun.h"
#import <React/RCTFabricComponentsPlugins.h>
#import "CoCodeSourceTextRunComponentDescriptor.h"
#import <react/renderer/components/CoCodeSourceTextSpec/Props.h>
#import <react/renderer/components/CoCodeSourceTextSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface CoCodeSourceTextRun () <RCTCoCodeSourceTextRunViewProtocol>

@end

@implementation CoCodeSourceTextRun {
  NSString *_text;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<
      CoCodeSourceTextRunComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps =
        std::make_shared<const CoCodeSourceTextRunProps>();
    _props = defaultProps;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props
           oldProps:(Props::Shared const &)oldProps {
  const auto &oldViewProps =
      *std::static_pointer_cast<CoCodeSourceTextRunProps const>(_props);
  const auto &newViewProps =
      *std::static_pointer_cast<CoCodeSourceTextRunProps const>(props);

  if (newViewProps.text != oldViewProps.text) {
    NSString *text = [NSString stringWithUTF8String:newViewProps.text.c_str()];
    _text = text;
  }

  [super updateProps:props oldProps:oldProps];
}

+ (BOOL)shouldBeRecycled {
  return NO;
}

Class<RCTComponentViewProtocol> CoCodeSourceTextRunCls(void) {
  return CoCodeSourceTextRun.class;
}

@end

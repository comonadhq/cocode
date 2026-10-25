#import <React/RCTUIManager.h>
#import <React/RCTViewManager.h>

@interface CoCodeSourceTextManager : RCTViewManager
@end

@implementation CoCodeSourceTextManager

RCT_EXPORT_MODULE(CoCodeSourceText)

- (UIView *)view {
  return [[UIView alloc] init];
}

@end

@interface CoCodeSourceTextRunManager : RCTViewManager
@end

@implementation CoCodeSourceTextRunManager

RCT_EXPORT_MODULE(CoCodeSourceTextRun)

- (UIView *)view {
  return nil;
}

@end

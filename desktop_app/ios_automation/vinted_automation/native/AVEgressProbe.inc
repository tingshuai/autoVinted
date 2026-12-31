// AutoVinted WDA extension v1. Included in FBCustomCommands.m before its implementation.
// All HTTPS I/O is performed by NSURLSession IN THE PHONE RUNNER PROCESS.
#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <sys/utsname.h>

@interface AVEgressProbe : NSObject <NSURLSessionDataDelegate, NSURLSessionTaskDelegate>
@property(nonatomic, strong) NSDictionary *context;
@property(nonatomic, strong) NSString *endpoint;
@property(nonatomic, strong) NSMutableData *data;
@property(nonatomic, strong) NSURLSession *session;
@property(nonatomic, strong) NSURLSessionDataTask *task;
@property(nonatomic, strong) NSOperationQueue *queue;
@property(nonatomic, strong) NSHTTPURLResponse *response;
@property(nonatomic, strong) NSDictionary *metrics;
@property(nonatomic, strong) NSDictionary *result;
@property(nonatomic, strong) NSDate *started;
@property(nonatomic, strong) NSString *failure;
- (void)start;
- (void)finish:(NSError *)error;
@end

static AVEgressProbe *AVCurrentProbe;
static NSString * const AVEgressVersion = @"autovinted-native-https-v1";
static NSString * const AVEgressBuildMarker = @"AUTOVINTED_WDA_BUILD_unmanaged";

// The running, installed Runner supplies its own profile expiry to a new workstation.
static NSString *AVProfileExpiry(void) {
  static NSString *expiry;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSURL *url = [NSBundle.mainBundle URLForResource:@"embedded" withExtension:@"mobileprovision"];
    NSData *data = url ? [NSData dataWithContentsOfURL:url] : nil;
    if (!data || data.length > 4 * 1024 * 1024) return;
    NSData *start = [@"<plist" dataUsingEncoding:NSUTF8StringEncoding];
    NSData *end = [@"</plist>" dataUsingEncoding:NSUTF8StringEncoding];
    NSRange open = [data rangeOfData:start options:0 range:NSMakeRange(0, data.length)];
    if (open.location == NSNotFound) return;
    NSRange tail = NSMakeRange(NSMaxRange(open), data.length - NSMaxRange(open));
    NSRange close = [data rangeOfData:end options:0 range:tail];
    if (close.location == NSNotFound) return;
    NSData *payload = [data subdataWithRange:NSMakeRange(open.location, NSMaxRange(close) - open.location)];
    id profile = [NSPropertyListSerialization propertyListWithData:payload options:NSPropertyListImmutable
                                                            format:NULL error:NULL];
    NSDate *date = [profile isKindOfClass:NSDictionary.class] ? profile[@"ExpirationDate"] : nil;
    if ([date isKindOfClass:NSDate.class]) expiry = [[NSISO8601DateFormatter new] stringFromDate:date];
  });
  return expiry ?: @"";
}

static NSString *AVTimestamp(NSDate *date) {
  NSISO8601DateFormatter *formatter = [NSISO8601DateFormatter new];
  formatter.formatOptions = NSISO8601DateFormatWithInternetDateTime | NSISO8601DateFormatWithFractionalSeconds;
  return [formatter stringFromDate:date];
}

static NSDictionary *AVError(NSError *error) {
  if (!error) return @{};
  NSMutableDictionary *value = [@{@"domain":error.domain, @"code":@(error.code),
    @"description":error.localizedDescription ?: @"unknown",
    @"reason":error.localizedFailureReason ?: @"unknown",
    @"recovery":error.localizedRecoverySuggestion ?: @"unknown"} mutableCopy];
  NSError *underlying = error.userInfo[NSUnderlyingErrorKey];
  if (underlying && underlying != error) value[@"underlying"] = AVError(underlying);
  return value;
}

@implementation AVEgressProbe
- (void)start {
  self.started = [NSDate date];
  self.data = [NSMutableData data];
  self.queue = [NSOperationQueue new]; self.queue.maxConcurrentOperationCount = 1;
  NSURLSessionConfiguration *configuration = [NSURLSessionConfiguration ephemeralSessionConfiguration];
  configuration.URLCache = nil; configuration.HTTPCookieStorage = nil;
  configuration.requestCachePolicy = NSURLRequestReloadIgnoringLocalAndRemoteCacheData;
  configuration.timeoutIntervalForRequest = 14; configuration.timeoutIntervalForResource = 15;
  configuration.waitsForConnectivity = NO;
  // Do not set connectionProxyDictionary: observe the actual current system/VPN path.
  self.session = [NSURLSession sessionWithConfiguration:configuration delegate:self delegateQueue:self.queue];
  NSString *url = [self.endpoint stringByAppendingFormat:@"?autovinted=%@&t=%.0f",
    self.context[@"nonce"], self.started.timeIntervalSince1970 * 1000];
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:url]];
  request.HTTPMethod = @"GET";
  [request setValue:@"application/json" forHTTPHeaderField:@"Accept"];
  [request setValue:@"no-cache, no-store, max-age=0" forHTTPHeaderField:@"Cache-Control"];
  [request setValue:@"no-cache" forHTTPHeaderField:@"Pragma"];
  self.task = [self.session dataTaskWithRequest:request];
  [self.task resume];
  // Resource timeout independent of response trickling, no wait on WDA's control thread.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    [self.queue addOperationWithBlock:^{
      @synchronized(self) { if (self.result) return; }
      self.failure = @"site_timeout";
      [self.task cancel];
      [self finish:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorTimedOut userInfo:nil]];
    }];
  });
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task
 didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))handler {
  self.response = (NSHTTPURLResponse *)response;
  if (response.expectedContentLength > 65536) { self.failure = @"response_too_large"; handler(NSURLSessionResponseCancel); }
  else handler(NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
  if (self.data.length + data.length > 65536) { self.failure = @"response_too_large"; [task cancel]; }
  else [self.data appendData:data];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
 willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
 completionHandler:(void (^)(NSURLRequest *))handler {
  self.response = response; self.failure = @"redirect_rejected"; handler(nil);
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didFinishCollectingMetrics:(NSURLSessionTaskMetrics *)metrics {
  NSMutableArray *transactions = [NSMutableArray array];
  for (NSURLSessionTaskTransactionMetrics *item in metrics.transactionMetrics) {
    NSMutableDictionary *entry = [@{@"protocol":item.networkProtocolName ?: @"unknown",
      @"resourceFetchType":@(item.resourceFetchType), @"proxyConnection":@(item.proxyConnection),
      @"reusedConnection":@(item.reusedConnection)} mutableCopy];
    NSDictionary *dates = @{@"dnsStart":item.domainLookupStartDate ?: NSNull.null,
      @"dnsEnd":item.domainLookupEndDate ?: NSNull.null, @"connectStart":item.connectStartDate ?: NSNull.null,
      @"connectEnd":item.connectEndDate ?: NSNull.null, @"tlsStart":item.secureConnectionStartDate ?: NSNull.null,
      @"tlsEnd":item.secureConnectionEndDate ?: NSNull.null, @"requestStart":item.requestStartDate ?: NSNull.null,
      @"responseStart":item.responseStartDate ?: NSNull.null, @"responseEnd":item.responseEndDate ?: NSNull.null};
    for (NSString *key in dates) entry[key] = [dates[key] isKindOfClass:NSDate.class] ? AVTimestamp(dates[key]) : NSNull.null;
    if (@available(iOS 13.0, *)) {
      entry[@"localAddress"] = item.localAddress ?: NSNull.null;
      entry[@"remoteAddress"] = item.remoteAddress ?: NSNull.null;
    }
    [transactions addObject:entry];
  }
  self.metrics = @{@"transactions":transactions, @"durationMs":@(metrics.taskInterval.duration * 1000)};
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error { [self finish:error]; }
- (void)finish:(NSError *)error {
  @synchronized(self) {
    if (self.result) return;
    NSString *category = self.failure;
    if (!category && error) {
      switch (error.code) {
        case NSURLErrorTimedOut: category = @"site_timeout"; break;
        case NSURLErrorCannotFindHost: case NSURLErrorDNSLookupFailed: category = @"dns_error"; break;
        case NSURLErrorSecureConnectionFailed: case NSURLErrorServerCertificateUntrusted:
        case NSURLErrorServerCertificateHasBadDate: case NSURLErrorServerCertificateHasUnknownRoot:
        case NSURLErrorServerCertificateNotYetValid: category = @"tls_error"; break;
        case NSURLErrorNetworkConnectionLost: category = @"connection_reset_or_lost"; break;
        case NSURLErrorCancelled: category = @"cancelled"; break;
        default: category = @"network_error";
      }
    }
    NSError *jsonError = nil;
    id body = self.data.length ? [NSJSONSerialization JSONObjectWithData:self.data options:0 error:&jsonError] : nil;
    NSInteger status = self.response.statusCode;
    if (!category && status == 429) category = @"rate_limited";
    if (!category && (status < 200 || status >= 300)) category = @"http_error";
    if (!category && (![body isKindOfClass:NSDictionary.class] || jsonError)) category = @"invalid_json";
    NSString *retryAfter = [self.response valueForHTTPHeaderField:@"Retry-After"];
    struct utsname hardware; uname(&hardware);
    NSDictionary *device = @{@"name":UIDevice.currentDevice.name ?: @"unknown", @"productType":[NSString stringWithUTF8String:hardware.machine],
      @"model":UIDevice.currentDevice.model ?: @"unknown", @"systemVersion":UIDevice.currentDevice.systemVersion,
      @"processId":@(NSProcessInfo.processInfo.processIdentifier)};
    self.result = @{@"state":@"done", @"version":AVEgressVersion, @"context":self.context,
      @"device":device, @"endpoint":self.endpoint, @"startedAt":AVTimestamp(self.started),
      @"finishedAt":AVTimestamp(NSDate.date), @"elapsedMs":@(-self.started.timeIntervalSinceNow * 1000),
      @"httpStatus":status ? @(status) : NSNull.null, @"retryAfter":retryAfter ?: NSNull.null,
      @"errorCategory":category ?: NSNull.null, @"networkError":AVError(error),
      @"jsonError":AVError(jsonError), @"body":body ?: NSNull.null,
      @"metrics":self.metrics ?: @{@"transactions":@[], @"phase":@"unknown"},
      @"cacheDisabled":@YES, @"transport":@"phone-NSURLSession-system-network"};
  }
  [self.session finishTasksAndInvalidate];
}
@end


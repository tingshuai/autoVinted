// Insert inside FBCustomCommands implementation. Endpoints use the device USB WDA channel.
+ (id<FBResponsePayload>)handleAVEgressStart:(FBRouteRequest *)request {
  NSDictionary *context = request.arguments[@"context"];
  NSDictionary *endpoints = @{@"ipinfo4":@"https://ipinfo.io/json", @"ipinfo6":@"https://v6.ipinfo.io/json",
    @"ipwhois":@"https://ipwho.is/", @"ipapi":@"https://api.ipapi.is/"};
  NSString *endpoint = endpoints[request.arguments[@"provider"]];
  if (![context isKindOfClass:NSDictionary.class] || !endpoint) return FBResponseWithObject(@{@"state":@"invalid_request"});
  for (NSString *key in @[@"nonce", @"udid", @"pairKey", @"taskId", @"runId", @"phase", @"requestedAt"]) {
    if (![context[key] isKindOfClass:NSString.class] || [context[key] length] == 0 || [context[key] length] > 256)
      return FBResponseWithObject(@{@"state":@"invalid_context", @"field":key});
  }
  NSCharacterSet *bad = [[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet];
  if ([context[@"nonce"] length] != 32 || [context[@"nonce"] rangeOfCharacterFromSet:bad].location != NSNotFound)
    return FBResponseWithObject(@{@"state":@"invalid_nonce"});
  @synchronized(self) {
    if (AVCurrentProbe && [AVCurrentProbe.context[@"nonce"] isEqual:context[@"nonce"]])
      return FBResponseWithObject(@{@"state":@"accepted", @"context":AVCurrentProbe.context, @"version":AVEgressVersion});
    if (AVCurrentProbe && !AVCurrentProbe.result) return FBResponseWithObject(@{@"state":@"busy", @"version":AVEgressVersion});
    AVCurrentProbe = [AVEgressProbe new]; AVCurrentProbe.context = context; AVCurrentProbe.endpoint = endpoint;
    [AVCurrentProbe start];
    return FBResponseWithObject(@{@"state":@"accepted", @"context":context, @"version":AVEgressVersion});
  }
}
+ (id<FBResponsePayload>)handleAVEgressResult:(FBRouteRequest *)request {
  @synchronized(self) {
    if (!AVCurrentProbe || ![AVCurrentProbe.context[@"nonce"] isEqual:request.parameters[@"nonce"]])
      return FBResponseWithObject(@{@"state":@"unknown_probe", @"version":AVEgressVersion,
        @"buildId":[AVEgressBuildMarker substringFromIndex:[@"AUTOVINTED_WDA_BUILD_" length]],
        @"nonce":request.parameters[@"nonce"] ?: @"", @"profileExpiresAt":AVProfileExpiry()});
    @synchronized(AVCurrentProbe) {
      return FBResponseWithObject(AVCurrentProbe.result ?: @{@"state":@"running", @"context":AVCurrentProbe.context, @"version":AVEgressVersion});
    }
  }
}
+ (id<FBResponsePayload>)handleAVEgressCancel:(FBRouteRequest *)request {
  @synchronized(self) {
    if (AVCurrentProbe && [AVCurrentProbe.context[@"nonce"] isEqual:request.parameters[@"nonce"]]) [AVCurrentProbe.task cancel];
    return FBResponseWithObject(@{@"state":@"cancel_requested", @"version":AVEgressVersion});
  }
}


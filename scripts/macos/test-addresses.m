#define ERGO_UNIT_TEST
#import "launcher.m"

int main(void) {
    @autoreleasepool {
        NSArray *valid = @[
            @[@" http://127.0.0.1:4173 ", @"http://127.0.0.1:4173", @"http://127.0.0.1:4173"],
            @[@"http://[::1]:5173", @"http://[::1]:5173", @"http://[::1]:5173"],
            @[@"HTTPS://code.example.org/project", @"https://code.example.org/project", @"https://code.example.org"],
            @[@"https://code.example.org/team/private-path", @"https://code.example.org/team/private-path", @"https://code.example.org"]
        ];
        for (NSArray *row in valid) {
            NSString *origin = nil;
            NSURL *url = ServerURL(row[0], &origin);
            if (![url.absoluteString isEqualToString:row[1]] || ![origin isEqualToString:row[2]]) {
                fprintf(stderr, "Valid server address fixture failed: %s\n", [row[0] UTF8String]);
                return 1;
            }
        }
        NSArray *invalid = @[@"", @"example.org", @"file:///etc/hosts", @"javascript:alert(1)", @"ssh://user@example.org",
            @"https://", @"https://invalid host", @"https://user:pass@example.org", @"https://@example.org",
            @"https://example.org/path?key=sample", @"https://example.org/#sample",
            @"http://localhost:65536", @"http://localhost:0", @"http://localhost:notaport",
            @"https://one.example\\@two.example", @"https://one.example/\nnext"];
        for (NSString *address in invalid) {
            if (ServerURL(address, NULL)) {
                fprintf(stderr,"Invalid server address accepted: %s\n",address.UTF8String);
                return 1;
            }
        }
        printf("%lu Mac launcher address checks passed.\n",(unsigned long)(valid.count + invalid.count));
    }
    return 0;
}

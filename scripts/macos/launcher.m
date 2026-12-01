#import <AppKit/AppKit.h>

static NSString *const ServerOriginPreference = @"ServerOrigin";

// Keep paths available for browser routing. Save only the scheme, host and port.
static NSURL *ServerURL(NSString *text, NSString **origin) {
    NSString *address = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!address.length || [address rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location != NSNotFound ||
        [address rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
        [address containsString:@"\\"]) return nil;
    NSURLComponents *parts = [NSURLComponents componentsWithString:address];
    NSString *scheme = parts.scheme.lowercaseString;
    if (!([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"]) ||
        !parts.host.length || parts.user != nil || parts.password != nil ||
        parts.query != nil || parts.fragment != nil) return nil;
    NSNumber *port = parts.port;
    if (port && (port.integerValue < 1 || port.integerValue > 65535)) return nil;
    parts.scheme = scheme;
    NSURL *url = parts.URL;
    if (!url) return nil;
    if (origin) {
        parts.path = @"";
        *origin = parts.URL.absoluteString;
    }
    return url;
}

static NSURL *LocalLauncher(void) {
    return [NSBundle.mainBundle URLForResource:@"Start Ergo Proxy" withExtension:@"command" subdirectory:@"bridge"];
}
static NSURL *OfflinePreview(void) {
    return [NSBundle.mainBundle URLForResource:@"Preview" withExtension:@"html"];
}

static BOOL BundleReady(void) {
    NSURL *command = LocalLauncher();
    if (!command || ![NSFileManager.defaultManager isExecutableFileAtPath:command.path]) return NO;
    NSURL *bridge = command.URLByDeletingLastPathComponent;
    for (NSString *path in @[@"server.mjs", @"package.json", @"public/index.html"]) {
        if (![NSFileManager.defaultManager isReadableFileAtPath:[bridge URLByAppendingPathComponent:path].path]) return NO;
    }
    NSURL *preview = OfflinePreview();
    return preview && [NSFileManager.defaultManager isReadableFileAtPath:preview.path];
}

@interface ErgoLauncher : NSObject <NSApplicationDelegate>
- (void)chooseConnection;
@end

@implementation ErgoLauncher

- (void)showError:(NSString *)message details:(NSString *)details {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.alertStyle = NSAlertStyleWarning;
    alert.messageText = message;
    alert.informativeText = details;
    [alert addButtonWithTitle:@"OK"];
    [alert runModal];
}

- (void)openFile:(NSURL *)file withApplication:(NSURL *)application errorTitle:(NSString *)title {
    NSWorkspaceOpenConfiguration *configuration = [NSWorkspaceOpenConfiguration configuration];
    configuration.activates = YES;
    [NSWorkspace.sharedWorkspace openURLs:@[file] withApplicationAtURL:application
        configuration:configuration completionHandler:^(NSRunningApplication *app, NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (error || !app) {
                    [self showError:title details:error.localizedDescription ?: @"Check the application and try again."];
                    [self chooseConnection];
                } else {
                    [NSApp terminate:nil];
                }
            });
        }];
}

- (void)chooseConnection {
    NSString *saved = [NSUserDefaults.standardUserDefaults stringForKey:ServerOriginPreference];
    NSString *address = ServerURL(saved, NULL) ? saved : @"http://127.0.0.1:4173";
    for (;;) {
        NSAlert *alert = [[NSAlert alloc] init];
        alert.messageText = @"Open Ergo Proxy";
        alert.informativeText = @"Connect to your server, start a local project, or explore a sample session offline.";
        [alert addButtonWithTitle:@"Open server"];
        [alert addButtonWithTitle:@"Start on this Mac"];
        [alert addButtonWithTitle:@"Open offline preview"];
        NSButton *quit = [alert addButtonWithTitle:@"Quit"];
        quit.keyEquivalent = @"\033";

        NSView *form = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 360, 51)];
        NSTextField *label = [NSTextField labelWithString:@"Server address"];
        label.frame = NSMakeRect(0, 30, 360, 18);
        [form addSubview:label];
        NSTextField *field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 1, 360, 25)];
        field.stringValue = address;
        field.placeholderString = @"https://your-server.example";
        field.accessibilityLabel = label.stringValue;
        [form addSubview:field];
        alert.accessoryView = form;
        alert.window.initialFirstResponder = field;
        NSModalResponse choice = [alert runModal];

        if (choice == NSAlertFirstButtonReturn) {
            address = field.stringValue;
            NSString *origin = nil;
            NSURL *url = ServerURL(address, &origin);
            if (!url) {
                [self showError:@"Check the server address"
                         details:@"Use an http:// or https:// address with a host and an optional port or path. Remove any login, query or fragment. Enter the bridge token in Ergo Proxy’s Connection settings."];
                continue;
            }
            if (![NSWorkspace.sharedWorkspace openURL:url]) {
                [self showError:@"Couldn’t open the default browser" details:@"Check your default browser in System Settings and try again."];
                continue;
            }
            [NSUserDefaults.standardUserDefaults setObject:origin forKey:ServerOriginPreference];
        } else if (choice == NSAlertSecondButtonReturn) {
            if (!BundleReady()) {
                [self showError:@"The local bridge is missing" details:@"Extract a fresh copy of the complete Ergo Proxy.app from the Mac download."];
                continue;
            }
            NSURL *terminal = [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:@"com.apple.Terminal"];
            if (!terminal) {
                [self showError:@"Terminal is unavailable" details:@"macOS Terminal is required to run the local bridge."];
                continue;
            }
            [self openFile:LocalLauncher() withApplication:terminal errorTitle:@"Couldn’t open the local launcher"];
            return;
        } else if (choice == NSAlertThirdButtonReturn) {
            NSURL *preview = OfflinePreview();
            // The user may associate .html with a text editor. Ask Launch Services
            // for the HTTPS handler and pass it the local file.
            NSURL *browser = [NSWorkspace.sharedWorkspace URLForApplicationToOpenURL:[NSURL URLWithString:@"https://localhost/"]];
            if (!preview || !browser) {
                [self showError:@"Couldn’t open the preview" details:@"Extract the complete Ergo Proxy.app and check your default web browser."];
                continue;
            }
            [self openFile:preview withApplication:browser errorTitle:@"Couldn’t open the preview"];
            return;
        }
        [NSApp terminate:nil];
        return;
    }
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    [NSApp activateIgnoringOtherApps:YES];
    [self chooseConnection];
}
@end

#ifndef ERGO_UNIT_TEST
static void SetUpMenus(NSApplication *application) {
    NSMenu *bar = [[NSMenu alloc] init];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:@"Ergo Proxy"];
    [appMenu addItemWithTitle:@"Quit Ergo Proxy" action:@selector(terminate:) keyEquivalent:@"q"];
    [bar addItem:[[NSMenuItem alloc] init]];
    [bar setSubmenu:appMenu forItem:bar.itemArray.lastObject];
    NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    [bar addItem:[[NSMenuItem alloc] init]];
    [bar setSubmenu:edit forItem:bar.itemArray.lastObject];
    application.mainMenu = bar;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 2 && strcmp(argv[1], "--check-installation") == 0) {
            if (!BundleReady()) {
                fputs("The bundled local launcher or bridge resources are missing.\n", stderr);
                return 1;
            }
            puts("Ergo Proxy launcher, bundled bridge and offline preview are ready.");
            return 0;
        }
        NSApplication *application = NSApplication.sharedApplication;
        [application setActivationPolicy:NSApplicationActivationPolicyRegular];
        SetUpMenus(application);
        __attribute__((objc_precise_lifetime)) ErgoLauncher *delegate = [[ErgoLauncher alloc] init];
        application.delegate = delegate;
        [application run];
        (void)delegate;
    }
    return 0;
}
#endif

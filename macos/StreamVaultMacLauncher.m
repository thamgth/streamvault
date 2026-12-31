#import <Cocoa/Cocoa.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <unistd.h>
#include <signal.h>

static const int kAppPort = 3847;
static NSString *const kAppUrl = @"http://127.0.0.1:3847";

@interface AppDelegate : NSObject <NSApplicationDelegate>
@property (nonatomic, strong) NSStatusItem *statusItem;
@property (nonatomic, strong) NSTask *nodeTask;
@property (nonatomic, copy) NSString *appResourcesDir;
@property (nonatomic, copy) NSString *dataDir;
@property (nonatomic, copy) NSString *defaultDownloadsDir;
@property (nonatomic, copy) NSString *binDir;
@end

@implementation AppDelegate

- (BOOL)isPortListening:(int)port {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return NO;

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)port);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    struct timeval tv;
    tv.tv_sec = 0;
    tv.tv_usec = 250000;
    setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    int res = connect(sock, (struct sockaddr *)&addr, sizeof(addr));
    close(sock);
    return (res == 0);
}

- (void)waitForServer:(int)port maxMillis:(int)maxMs {
    int waited = 0;
    while (waited < maxMs) {
        if ([self isPortListening:port]) return;
        usleep(120000);
        waited += 120;
    }
}

- (NSString *)findNodeExecutable {
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *home = NSHomeDirectory();

    NSArray<NSString *> *fixedCandidates = @[
        [self.binDir stringByAppendingPathComponent:@"node"],
        @"/opt/homebrew/bin/node",
        @"/usr/local/bin/node",
        @"/opt/local/bin/node",
        [home stringByAppendingPathComponent:@".volta/bin/node"],
        [home stringByAppendingPathComponent:@".asdf/shims/node"],
        [home stringByAppendingPathComponent:@".nodenv/shims/node"],
        [home stringByAppendingPathComponent:@".local/share/fnm/aliases/default/bin/node"],
        [home stringByAppendingPathComponent:@".local/bin/node"]
    ];
    for (NSString *path in fixedCandidates) {
        if ([fm isExecutableFileAtPath:path]) return path;
    }

    // Check nvm versions (~/.nvm/versions/node/vX.Y.Z/bin/node)
    NSString *nvmDir = [home stringByAppendingPathComponent:@".nvm/versions/node"];
    NSArray<NSString *> *versions = [fm contentsOfDirectoryAtPath:nvmDir error:nil];
    if (versions.count > 0) {
        NSArray<NSString *> *sorted = [versions sortedArrayUsingComparator:^NSComparisonResult(NSString *a, NSString *b) {
            return [b compare:a options:NSNumericSearch];
        }];
        for (NSString *ver in sorted) {
            NSString *candidate = [[nvmDir stringByAppendingPathComponent:ver] stringByAppendingPathComponent:@"bin/node"];
            if ([fm isExecutableFileAtPath:candidate]) return candidate;
        }
    }

    // Check current PATH
    NSString *pathEnv = [[NSProcessInfo processInfo] environment][@"PATH"] ?: @"";
    for (NSString *dir in [pathEnv componentsSeparatedByString:@":"]) {
        if (dir.length == 0) continue;
        NSString *candidate = [dir stringByAppendingPathComponent:@"node"];
        if ([fm isExecutableFileAtPath:candidate]) return candidate;
    }

    return nil;
}

- (void)showMissingNodeAlert {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.alertStyle = NSAlertStyleWarning;
    alert.messageText = @"Node.js est requis pour lancer StreamVault";
    alert.informativeText = @"Installez Node.js LTS (20+) depuis nodejs.org (ou via Homebrew : brew install node), puis relancez StreamVault.";
    [alert addButtonWithTitle:@"Ouvrir nodejs.org"];
    [alert addButtonWithTitle:@"Fermer"];
    NSModalResponse resp = [alert runModal];
    if (resp == NSAlertFirstButtonReturn) {
        [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:@"https://nodejs.org/"]];
    }
}

- (BOOL)startNodeServer:(NSString *)nodePath {
    NSString *serverJs = [self.appResourcesDir stringByAppendingPathComponent:@"server.js"];
    if (![[NSFileManager defaultManager] fileExistsAtPath:serverJs]) {
        NSAlert *alert = [[NSAlert alloc] init];
        alert.alertStyle = NSAlertStyleCritical;
        alert.messageText = @"Fichier server.js introuvable";
        alert.informativeText = serverJs;
        [alert runModal];
        return NO;
    }

    NSFileManager *fm = [NSFileManager defaultManager];
    [fm createDirectoryAtPath:self.dataDir withIntermediateDirectories:YES attributes:nil error:nil];
    [fm createDirectoryAtPath:self.defaultDownloadsDir withIntermediateDirectories:YES attributes:nil error:nil];
    [fm createDirectoryAtPath:self.binDir withIntermediateDirectories:YES attributes:nil error:nil];

    NSTask *task = [[NSTask alloc] init];
    task.launchPath = nodePath;
    task.arguments = @[serverJs];
    task.currentDirectoryPath = self.appResourcesDir;

    NSMutableDictionary *env = [[[NSProcessInfo processInfo] environment] mutableCopy];
    NSString *existingPath = env[@"PATH"] ?: @"/usr/bin:/bin:/usr/sbin:/sbin";
    env[@"PATH"] = [NSString stringWithFormat:@"/opt/homebrew/bin:/usr/local/bin:/opt/local/bin:%@", existingPath];
    env[@"PORT"] = [NSString stringWithFormat:@"%d", kAppPort];
    env[@"STREAMVAULT_DATA_DIR"] = self.dataDir;
    env[@"STREAMVAULT_DOWNLOADS_DIR"] = self.defaultDownloadsDir;
    env[@"STREAMVAULT_BIN_DIR"] = self.binDir;
    task.environment = env;

    // Discard stdout/stderr to avoid broken-pipe blocking
    task.standardOutput = [NSFileHandle fileHandleWithNullDevice];
    task.standardError = [NSFileHandle fileHandleWithNullDevice];

    @try {
        [task launch];
        self.nodeTask = task;
        return YES;
    } @catch (NSException *ex) {
        NSAlert *alert = [[NSAlert alloc] init];
        alert.alertStyle = NSAlertStyleCritical;
        alert.messageText = @"Impossible de démarrer StreamVault";
        alert.informativeText = ex.reason ?: @"Erreur inconnue.";
        [alert runModal];
        return NO;
    }
}

- (void)openAppWindow {
    NSFileManager *fm = [NSFileManager defaultManager];
    NSArray<NSString *> *appBrowsers = @[
        @"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        @"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        @"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    ];

    for (NSString *browserBin in appBrowsers) {
        if ([fm isExecutableFileAtPath:browserBin]) {
            NSString *profileDir = [self.dataDir stringByAppendingPathComponent:@"app-window"];
            [fm createDirectoryAtPath:profileDir withIntermediateDirectories:YES attributes:nil error:nil];
            NSTask *bTask = [[NSTask alloc] init];
            bTask.launchPath = browserBin;
            bTask.arguments = @[
                [NSString stringWithFormat:@"--app=%@", kAppUrl],
                @"--window-size=1180,820",
                [NSString stringWithFormat:@"--user-data-dir=%@", profileDir]
            ];
            @try {
                [bTask launch];
                return;
            } @catch (__unused NSException *e) {
                // Fall back to default browser
            }
        }
    }

    [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:kAppUrl]];
}

- (void)openDownloadsFolder {
    NSString *targetDir = self.defaultDownloadsDir;
    NSString *settingsPath = [self.dataDir stringByAppendingPathComponent:@"settings.json"];
    NSData *data = [NSData dataWithContentsOfFile:settingsPath];
    if (data) {
        id json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if ([json isKindOfClass:[NSDictionary class]]) {
            NSString *custom = json[@"downloadsDir"];
            if ([custom isKindOfClass:[NSString class]] && custom.length > 0) {
                targetDir = custom;
            }
        }
    }
    [[NSFileManager defaultManager] createDirectoryAtPath:targetDir withIntermediateDirectories:YES attributes:nil error:nil];
    [[NSWorkspace sharedWorkspace] openURL:[NSURL fileURLWithPath:targetDir isDirectory:YES]];
}

- (void)installEngines {
    NSString *script = [self.appResourcesDir stringByAppendingPathComponent:@"install-engines.command"];
    if ([[NSFileManager defaultManager] fileExistsAtPath:script]) {
        [[NSWorkspace sharedWorkspace] openURL:[NSURL fileURLWithPath:script]];
    }
}

- (void)setupStatusBar {
    self.statusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:NSSquareStatusItemLength];
    NSImage *icon = [NSApp applicationIconImage];
    if (icon) {
        NSImage *small = [icon copy];
        [small setSize:NSMakeSize(18, 18)];
        self.statusItem.button.image = small;
    } else {
        self.statusItem.button.title = @"SV";
    }
    self.statusItem.button.toolTip = @"StreamVault — Presse à vidéos locale";

    NSMenu *menu = [[NSMenu alloc] init];
    NSMenuItem *openItem = [[NSMenuItem alloc] initWithTitle:@"Ouvrir StreamVault" action:@selector(openAppWindow) keyEquivalent:@"o"];
    openItem.target = self;
    [menu addItem:openItem];

    NSMenuItem *folderItem = [[NSMenuItem alloc] initWithTitle:@"Ouvrir le dossier de téléchargements" action:@selector(openDownloadsFolder) keyEquivalent:@"d"];
    folderItem.target = self;
    [menu addItem:folderItem];

    NSMenuItem *enginesItem = [[NSMenuItem alloc] initWithTitle:@"Installer yt-dlp & ffmpeg…" action:@selector(installEngines) keyEquivalent:@""];
    enginesItem.target = self;
    [menu addItem:enginesItem];

    [menu addItem:[NSMenuItem separatorItem]];

    NSMenuItem *quitItem = [[NSMenuItem alloc] initWithTitle:@"Quitter StreamVault" action:@selector(terminate:) keyEquivalent:@"q"];
    quitItem.target = NSApp;
    [menu addItem:quitItem];

    self.statusItem.menu = menu;
}

- (void)applicationDidFinishLaunching:(NSNotification *)__unused notification {
    NSString *home = NSHomeDirectory();
    NSString *resPath = [[NSBundle mainBundle] resourcePath];
    self.appResourcesDir = [resPath stringByAppendingPathComponent:@"app"];
    self.dataDir = [home stringByAppendingPathComponent:@"Library/Application Support/StreamVault"];
    self.defaultDownloadsDir = [home stringByAppendingPathComponent:@"Downloads/StreamVault"];
    self.binDir = [self.dataDir stringByAppendingPathComponent:@"bin"];

    // Main app menu so Cmd+Q works seamlessly
    NSMenu *mainMenu = [[NSMenu alloc] init];
    NSMenuItem *appMenuItem = [[NSMenuItem alloc] init];
    [mainMenu addItem:appMenuItem];
    NSMenu *appMenu = [[NSMenu alloc] init];
    [appMenu addItemWithTitle:@"Ouvrir StreamVault" action:@selector(openAppWindow) keyEquivalent:@"o"];
    [appMenu addItemWithTitle:@"Dossier de téléchargements" action:@selector(openDownloadsFolder) keyEquivalent:@"d"];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"Quitter StreamVault" action:@selector(terminate:) keyEquivalent:@"q"];
    appMenuItem.submenu = appMenu;
    [NSApp setMainMenu:mainMenu];

    if (![self isPortListening:kAppPort]) {
        NSString *nodePath = [self findNodeExecutable];
        if (!nodePath) {
            [self showMissingNodeAlert];
            [NSApp terminate:nil];
            return;
        }
        if (![self startNodeServer:nodePath]) {
            [NSApp terminate:nil];
            return;
        }
        [self waitForServer:kAppPort maxMillis:8000];
    }

    [self setupStatusBar];
    [self openAppWindow];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)__unused sender hasVisibleWindows:(BOOL)__unused flag {
    [self openAppWindow];
    return YES;
}

- (void)applicationWillTerminate:(NSNotification *)__unused notification {
    if (self.nodeTask && [self.nodeTask isRunning]) {
        pid_t pid = [self.nodeTask processIdentifier];
        [self.nodeTask terminate];
        usleep(300000);
        if ([self.nodeTask isRunning] && pid > 0) {
            kill(pid, SIGKILL);
        }
    }
}

@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        AppDelegate *delegate = [[AppDelegate alloc] init];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}

#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>
#include <stdlib.h>
#include <stdio.h>

// Draw Ergo Proxy's existing two-stroke mark on a macOS application tile.
static CFDataRef IconPNG(int size) {
    CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(NULL, size, size, 8, 0, colors, kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(colors);
    if (!ctx) return NULL;
    CGContextScaleCTM(ctx, size / 128.0, size / 128.0);
    CGPathRef tile = CGPathCreateWithRoundedRect(CGRectMake(9, 9, 110, 110), 25, 25, NULL);
    CGContextSetRGBFillColor(ctx, 0.12, 0.29, 0.23, 1);
    CGContextAddPath(ctx, tile);
    CGContextFillPath(ctx);
    CGPathRelease(tile);
    CGContextTranslateCTM(ctx, 10, 116);
    CGContextScaleCTM(ctx, 3.3, -3.3);
    CGContextSetRGBFillColor(ctx, 0.97, 0.96, 0.90, 1);
    CGPoint mark1[] = {{3.7,23.3}, {13.8,8.3}, {21.5,8.3}, {11.4,23.3}};
    CGPoint mark2[] = {{16.1,23.3}, {23.7,12.1}, {29.0,12.1}, {21.4,23.3}};
    CGContextAddLines(ctx, mark1, 4);
    CGContextClosePath(ctx);
    CGContextAddLines(ctx, mark2, 4);
    CGContextClosePath(ctx);
    CGContextFillPath(ctx);
    CGImageRef image = CGBitmapContextCreateImage(ctx);
    CFMutableDataRef png = CFDataCreateMutable(NULL, 0);
    CGImageDestinationRef destination = CGImageDestinationCreateWithData(png, CFSTR("public.png"), 1, NULL);
    if (!destination) return NULL;
    CGImageDestinationAddImage(destination, image, NULL);
    int success = CGImageDestinationFinalize(destination);
    CFRelease(destination);
    CGImageRelease(image);
    CGContextRelease(ctx);
    if (!success) { CFRelease(png); return NULL; }
    return png;
}

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    const struct { const char *type; int pixels; } sizes[] = {
        {"icp4",16},{"icp5",32},{"icp6",64},{"ic07",128},{"ic08",256},{"ic09",512},{"ic10",1024},
        {"ic11",32},{"ic12",64},{"ic13",256},{"ic14",512}
    };
    CFMutableDataRef icon = CFDataCreateMutable(NULL, 0);
    CFDataAppendBytes(icon, (const UInt8 *)"icns\0\0\0\0", 8);
    for (size_t i = 0; i < sizeof(sizes) / sizeof(sizes[0]); i++) {
        CFDataRef png = IconPNG(sizes[i].pixels);
        if (!png) return 1;
        uint32_t length = CFSwapInt32HostToBig((uint32_t)CFDataGetLength(png) + 8);
        CFDataAppendBytes(icon, (const UInt8 *)sizes[i].type, 4);
        CFDataAppendBytes(icon, (const UInt8 *)&length, 4);
        CFDataAppendBytes(icon, CFDataGetBytePtr(png), CFDataGetLength(png));
        CFRelease(png);
    }
    uint32_t total = CFSwapInt32HostToBig((uint32_t)CFDataGetLength(icon));
    CFDataReplaceBytes(icon, CFRangeMake(4,4), (const UInt8 *)&total, 4);
    CGImageSourceRef check = CGImageSourceCreateWithData(icon, NULL);
    if (!check || !CGImageSourceGetCount(check)) return 1;
    FILE *file = fopen(argv[1], "wb");
    if (!file) return 1;
    size_t bytes = (size_t)CFDataGetLength(icon);
    int ok = fwrite(CFDataGetBytePtr(icon), 1, bytes, file) == bytes;
    if (fclose(file)) ok = 0;
    CFRelease(check);
    CFRelease(icon);
    return ok ? 0 : 1;
}

// encode.swift — PNG frame sequence + WAV -> H.264/AAC MP4 with AVFoundation (no ffmpeg needed).
// usage: swiftc -O encode.swift -o encode && ./encode <framesDir> <fps> <audio.wav|-> <out.mp4> [bitrateMbps]
import AVFoundation
import CoreImage
import ImageIO
import Foundation

let a = CommandLine.arguments
guard a.count >= 5 else { print("usage: encode <framesDir> <fps> <audio.wav|-> <out.mp4> [bitrateMbps]"); exit(2) }
let dir = URL(fileURLWithPath: a[1]), fps = Int32(a[2])!, audioPath = a[3], out = URL(fileURLWithPath: a[4])
let mbps = a.count > 5 ? Double(a[5])! : 24
let frames = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".png") }.sorted()
guard let first = frames.first else { print("no frames"); exit(1) }

func cg(_ name: String) -> CGImage {
  let src = CGImageSourceCreateWithURL(dir.appendingPathComponent(name) as CFURL, nil)!
  return CGImageSourceCreateImageAtIndex(src, 0, nil)!
}
let probe = cg(first), W = probe.width, H = probe.height
try? FileManager.default.removeItem(at: out)
let writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
writer.shouldOptimizeForNetworkUse = true

let vIn = AVAssetWriterInput(mediaType: .video, outputSettings: [
  AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: W, AVVideoHeightKey: H,
  AVVideoColorPropertiesKey: [AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                              AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                              AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2],
  AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: Int(mbps * 1_000_000),
                                    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                                    AVVideoExpectedSourceFrameRateKey: fps, AVVideoMaxKeyFrameIntervalKey: Int(fps) * 2,
                                    AVVideoAllowFrameReorderingKey: true, AVVideoH264EntropyModeKey: AVVideoH264EntropyModeCABAC],
])
vIn.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: vIn, sourcePixelBufferAttributes: [
  kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: W, kCVPixelBufferHeightKey as String: H])
writer.add(vIn)

var reader: AVAssetReader? = nil, aOut: AVAssetReaderTrackOutput? = nil, aIn: AVAssetWriterInput? = nil
if audioPath != "-" {
  let asset = AVURLAsset(url: URL(fileURLWithPath: audioPath))
  let track = asset.tracks(withMediaType: .audio).first!
  reader = try AVAssetReader(asset: asset)
  aOut = AVAssetReaderTrackOutput(track: track, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16,
    AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false])
  reader!.add(aOut!)
  aIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000,
    AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 320_000])
  aIn!.expectsMediaDataInRealTime = false
  writer.add(aIn!)
  reader!.startReading()
}
writer.startWriting()
writer.startSession(atSourceTime: .zero)

let ctx = CIContext(options: [.workingColorSpace: NSNull()])
let group = DispatchGroup()
group.enter()
var i = 0
vIn.requestMediaDataWhenReady(on: DispatchQueue(label: "v")) {
  while vIn.isReadyForMoreMediaData {
    if i >= frames.count { vIn.markAsFinished(); group.leave(); return }
    autoreleasepool {
      var pb: CVPixelBuffer?
      CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
      let img = cg(frames[i])
      CVPixelBufferLockBaseAddress(pb!, [])
      let c = CGContext(data: CVPixelBufferGetBaseAddress(pb!), width: W, height: H, bitsPerComponent: 8,
                        bytesPerRow: CVPixelBufferGetBytesPerRow(pb!), space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
      c.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
      CVPixelBufferUnlockBaseAddress(pb!, [])
      adaptor.append(pb!, withPresentationTime: CMTime(value: CMTimeValue(i), timescale: fps))
      i += 1
      if i % 300 == 0 { print("video \(i)/\(frames.count)"); fflush(stdout) }
    }
  }
}
if let aIn = aIn, let aOut = aOut {
  group.enter()
  aIn.requestMediaDataWhenReady(on: DispatchQueue(label: "a")) {
    while aIn.isReadyForMoreMediaData {
      if let sb = aOut.copyNextSampleBuffer() { aIn.append(sb) } else { aIn.markAsFinished(); group.leave(); return }
    }
  }
}
group.wait()
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
if writer.status != .completed { print("FAILED: \(String(describing: writer.error))"); exit(1) }
_ = ctx
print("wrote \(out.path) \(W)x\(H) @\(fps)fps, \(frames.count) frames")

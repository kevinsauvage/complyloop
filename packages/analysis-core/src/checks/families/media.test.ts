import { describe, expect, it } from "vitest";

import { parseSource } from "../../parse";
import {
  audioCaptionCheck,
  audioDescriptionOrAltCheck,
  audioDescriptionTrackCheck,
  autoplayMediaCheck,
  captionsLiveCheck,
  embedCanvasAltCheck,
  imageDetailedDescriptionCheck,
  mediaControlsPresentCheck,
  mediaKeyboardStaticCheck,
  nontemporalMediaAltCheck,
  officeDocsAltPresentCheck,
  videoCaptionCheck,
} from "./media";

function run(source: string): unknown[] {
  return autoplayMediaCheck.run(parseSource("media.tsx", source));
}

describe("autoplay-media", () => {
  it("flags statically enabled autoplay", () => {
    for (const source of [
      `<video autoPlay src="x.mp4" />`,
      `<video autoPlay="true" src="x.mp4" />`,
      `<video autoPlay={true} src="x.mp4" />`,
    ]) {
      expect(run(source)).toHaveLength(1);
    }
  });

  it("ignores explicitly disabled or dynamic autoplay", () => {
    for (const source of [
      `<video src="x.mp4" />`,
      `<video autoPlay={false} src="x.mp4" />`,
      `<video autoPlay="false" src="x.mp4" />`,
      `<video autoPlay={prefersReducedMotion} src="x.mp4" />`,
      `<audio autoPlay={false} src="x.mp3" />`,
    ]) {
      expect(run(source)).toHaveLength(0);
    }
  });
});

describe("audio-caption", () => {
  it("flags audio without a captions or descriptions track", () => {
    expect(
      audioCaptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <audio src="/podcast.mp3" controls />;`,
        ),
      ),
    ).toHaveLength(1);
  });

  it("accepts audio with a descriptions track", () => {
    expect(
      audioCaptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <audio controls>
              <track kind="descriptions" src="/podcast.vtt" />
            </audio>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("accepts audio with an adjacent transcript link", () => {
    expect(
      audioCaptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <>
              <audio src="/podcast.mp3" controls />
              <a href="/transcript.html">Read transcript</a>
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("accepts audio with aria-describedby pointing to transcript text", () => {
    expect(
      audioCaptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <>
              <audio src="/podcast.mp3" controls aria-describedby="transcript" />
              <p id="transcript">Full transcription of the episode</p>
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("audio-description-or-alt", () => {
  it("warns on video without description track or transcript", () => {
    const findings = audioDescriptionOrAltCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => <video src="/talk.mp4" controls />;`,
      ),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.checkId).toBe("audio-description-or-alt");
  });

  it("accepts descriptions track", () => {
    expect(
      audioDescriptionOrAltCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <video controls>
              <track kind="descriptions" src="/talk-ad.vtt" />
            </video>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("accepts adjacent transcript link", () => {
    expect(
      audioDescriptionOrAltCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <>
              <video src="/talk.mp4" controls />
              <a href="/talk-transcript.txt">Transcript</a>
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("audio-description-track", () => {
  it("warns on video without descriptions track", () => {
    const findings = audioDescriptionTrackCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => <video src="/talk.mp4" controls />;`,
      ),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.kind).toBe("warning");
  });

  it("accepts video with descriptions track", () => {
    expect(
      audioDescriptionTrackCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <video controls>
              <track kind="descriptions" src="/talk-ad.vtt" />
            </video>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("video-caption", () => {
  it("flags a video with no captions track", () => {
    const findings = videoCaptionCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => <video src="/talk.mp4" controls />;`,
      ),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.checkId).toBe("video-caption");
    expect(findings[0]?.kind).toBe("violation");
  });

  it("accepts a video with a captions track", () => {
    expect(
      videoCaptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <video controls>
              <source src="/talk.mp4" />
              <track kind="captions" src="/talk.vtt" srcLang="en" />
            </video>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("accepts subtitles as a captions equivalent", () => {
    expect(
      videoCaptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <video controls>
              <track kind="subtitles" src="/talk.vtt" srcLang="fr" />
            </video>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("warns on YouTube and Vimeo embeds instead of passing 4.3", () => {
    const youtube = videoCaptionCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => <iframe src="https://www.youtube.com/embed/abc" title="Talk" />;`,
      ),
    );
    expect(youtube).toHaveLength(1);
    expect(youtube[0]?.kind).toBe("warning");
    expect(youtube[0]?.confidence).toBe("low");

    const vimeo = videoCaptionCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => <iframe src="https://player.vimeo.com/video/123" title="Talk" />;`,
      ),
    );
    expect(vimeo).toHaveLength(1);
    expect(vimeo[0]?.kind).toBe("warning");
  });

  it("does not flag unrelated iframes", () => {
    expect(
      videoCaptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <iframe src="https://maps.example.com" title="Map" />;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("treats player components and src-less iframes as unknown embeds", () => {
    expect(
      videoCaptionCheck.run(
        parseSource("test.tsx", `const A = () => <YouTube id="abc" />;`),
      ),
    ).toHaveLength(1);

    // No src, and a src that is an expression the scan cannot read: neither is
    // provably a captioned video host.
    expect(
      videoCaptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = ({ url }) => (<><iframe title="a" /><iframe src={url} title="b" /></>);`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("captions-live", () => {
  it("warns on live video without captions track", () => {
    const findings = captionsLiveCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => <video src="/live/stream.m3u8" controls />;`,
      ),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.checkId).toBe("captions-live");
  });

  it("accepts live video with captions track", () => {
    expect(
      captionsLiveCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <video src="/live/stream.m3u8" controls>
              <track kind="captions" src="/live.vtt" />
            </video>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores prerecorded video", () => {
    expect(
      captionsLiveCheck.run(
        parseSource("test.tsx", `const A = () => <video src="/talk.mp4" />;`),
      ),
    ).toHaveLength(0);
  });
});

describe("media-controls-present", () => {
  it("flags video without controls", () => {
    expect(
      mediaControlsPresentCheck.run(
        parseSource("test.tsx", `const A = () => <video src="/x.mp4" />;`),
      ),
    ).toHaveLength(1);
  });

  it("accepts native controls", () => {
    expect(
      mediaControlsPresentCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <video src="/x.mp4" controls />;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("accepts custom player with keyboard handlers", () => {
    expect(
      mediaControlsPresentCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <video src="/x.mp4" onKeyDown={() => {}} />;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores non-media elements and spread props", () => {
    expect(
      mediaControlsPresentCheck.run(
        parseSource(
          "test.tsx",
          `const A = (props) => (<><div /><video {...props} src="/x.mp4" /></>);`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("media-keyboard-static", () => {
  it("flags object without keyboard path", () => {
    expect(
      mediaKeyboardStaticCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <object data="/chart.svg" />;`,
        ),
      ),
    ).toHaveLength(1);
  });

  it("ignores spread props, hidden embeds, and unrelated tags", () => {
    expect(
      mediaKeyboardStaticCheck.run(
        parseSource(
          "test.tsx",
          `const A = (props) => (
            <>
              <div />
              <object {...props} data="/chart.svg" />
              <embed src="/chart.svg" aria-hidden="true" />
              <object data="/chart.svg" role="presentation" />
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("accepts object with tabIndex", () => {
    expect(
      mediaKeyboardStaticCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <object data="/chart.svg" tabIndex={0} />;`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("nontemporal-media-alt", () => {
  it("flags object and embed without alternatives", () => {
    const findings = nontemporalMediaAltCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => (<><object data="/doc.pdf" /><embed src="/doc.pdf" /></>);`,
      ),
    );

    expect(findings).toHaveLength(2);
    expect(findings.every((finding) => finding.kind === "violation")).toBe(
      true,
    );
  });

  it("accepts aria name and title", () => {
    expect(
      nontemporalMediaAltCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <>
              <object data="/doc.pdf" title="Brochure PDF" />
              <embed src="/doc.pdf" aria-label="Brochure PDF" />
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("accepts adjacent link or button alternatives", () => {
    expect(
      nontemporalMediaAltCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <>
              <object data="/diagram.pdf" />
              <a href="/diagram.txt">Text alternative</a>
              <embed src="/report.pdf" />
              <button>Open text summary</button>
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores image/* object and embed handled by img-alt", () => {
    expect(
      nontemporalMediaAltCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (<><object type="image/svg+xml" /><embed type="image/png" /></>);`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores temporal media, spread props, and hidden embeds", () => {
    expect(
      nontemporalMediaAltCheck.run(
        parseSource(
          "test.tsx",
          `const A = (props) => (
            <>
              <div />
              <object {...props} data="/clip.mp4" />
              <object type="video/mp4" data="/clip.mp4" />
              <embed type="audio/mpeg" src="/clip.mp3" />
              <embed src="/chart.svg" aria-hidden="true" />
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("accepts adjacent named links and buttons without fallback content", () => {
    expect(
      nontemporalMediaAltCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <>
              <object data="/chart.svg" />
              <a href="/chart.txt" aria-label="Text version" />
              <button aria-labelledby="ref" aria-label="Open summary" />
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("embed-canvas-alt", () => {
  const runEmbed = (code: string) =>
    embedCanvasAltCheck.run(parseSource("test.tsx", code));

  it("flags a bare canvas and a bare image embed", () => {
    expect(
      runEmbed(
        `const A = () => (<><canvas /><embed type="image/png" src="/a.png" /></>);`,
      ),
    ).toHaveLength(2);
  });

  it("accepts named, decorative, fallback and adjacent-link versions", () => {
    expect(
      runEmbed(`const A = () => (
        <>
          <canvas role="img" aria-label="Sales chart" />
          <canvas aria-hidden="true" />
          <canvas>Fallback text</canvas>
          <canvas />
          <a href="/data">Data table</a>
          <embed type="image/png" src="/a.png" aria-hidden="true" />
          <embed type="image/png" src="/a.png" role="img" aria-label="Logo" />
        </>
      );`),
    ).toHaveLength(0);
  });

  it("ignores non-image embeds", () => {
    expect(runEmbed(`const A = () => <embed src="/doc.pdf" />;`)).toHaveLength(
      0,
    );
  });
});

describe("image-detailed-description", () => {
  it("warns on chart-like images without a long description", () => {
    expect(
      imageDetailedDescriptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <img src="/sales-chart.png" alt="Sales" />;`,
        ),
      ),
    ).toHaveLength(1);
  });

  it("accepts aria-describedby", () => {
    expect(
      imageDetailedDescriptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <img src="/chart.png" alt="Sales" aria-describedby="desc" />;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores decorative and simple images", () => {
    expect(
      imageDetailedDescriptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <img src="/logo.png" alt="" />;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("warns on a long alt even when the source looks simple", () => {
    const longAlt =
      "A bar chart comparing quarterly revenue across the four regions we report on, 2019 to 2024";
    const findings = imageDetailedDescriptionCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => <img src="/figure.png" alt="${longAlt}" />;`,
      ),
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]?.kind).toBe("warning");
  });

  it("ignores spread props and images named by a surrounding control", () => {
    expect(
      imageDetailedDescriptionCheck.run(
        parseSource(
          "test.tsx",
          `const A = (props) => (
            <>
              <img {...props} src="/chart.png" alt="Chart" />
              <button><img src="/chart.png" alt="Chart" /></button>
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("office-docs-alt-present", () => {
  it("warns on office document link without adjacent alternative", () => {
    const findings = officeDocsAltPresentCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => <a href="/guide.pdf">Guide</a>;`,
      ),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.kind).toBe("warning");
  });

  it("accepts office link with adjacent html alternative", () => {
    expect(
      officeDocsAltPresentCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <>
              <a href="/guide.pdf">Guide (PDF)</a>
              <a href="/guide.html">HTML version</a>
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("accepts a link description long enough to stand alone", () => {
    expect(
      officeDocsAltPresentCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => (
            <>
              <a href="/guide.pdf">Guide</a>
              <a href="/help">Read the full accessible summary of this guide</a>
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores spread props, non-office links, and unrelated siblings", () => {
    expect(
      officeDocsAltPresentCheck.run(
        parseSource(
          "test.tsx",
          `const A = (props) => (
            <>
              <a {...props} href="/guide.pdf">Guide</a>
              <a href="/pricing">Pricing</a>
              <a />
            </>
          );`,
        ),
      ),
    ).toHaveLength(0);
  });
});

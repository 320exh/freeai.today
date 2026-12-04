import { ImageResponse } from "next/og";
import type { SocialImageData } from "@/lib/social-image-data";

export const SOCIAL_IMAGE_SIZE = { width: 1200, height: 630 } as const;

export function renderSocialImage({ entityType, title, detail }: SocialImageData): ImageResponse {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          padding: "58px",
          border: "14px solid #dcd8cc",
          backgroundColor: "#f4f2ec",
          color: "#191814",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              color: "#191814",
              fontFamily: 'Georgia, "Times New Roman", serif',
              fontSize: "30px",
              fontWeight: 600,
              letterSpacing: "-0.02em",
              lineHeight: 1,
            }}
          >
            <span>FreeAI</span>
            <span
              style={{
                display: "flex",
                alignItems: "center",
                marginLeft: "0.16em",
                padding: "0.05em 0.25em",
                backgroundColor: "#e2f04b",
                color: "#191814",
                fontFamily: "ui-monospace, Menlo, Consolas, monospace",
                fontSize: "0.42em",
                fontWeight: 500,
                letterSpacing: 0,
                lineHeight: 1,
                transform: "translateY(1px)",
              }}
            >
              .today
            </span>
          </div>
          <span style={{ color: "#55524a", fontSize: "20px", letterSpacing: "0.12em" }}>
            {entityType.toUpperCase()}
          </span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", marginTop: "74px", gap: "20px" }}>
          <div
            style={{
              maxWidth: "1020px",
              fontSize: "64px",
              fontWeight: 600,
              lineHeight: 1.08,
            }}
          >
            {title}
          </div>
          <div
            style={{
              alignSelf: "flex-start",
              border: "1px solid #bab5a6",
              backgroundColor: "#fdfcf8",
              padding: "13px 18px",
              color: "#55524a",
              fontSize: "25px",
            }}
          >
            {detail}
          </div>
        </div>
        <div
          style={{
            display: "flex",
            marginTop: "auto",
            borderTop: "2px solid #191814",
            paddingTop: "18px",
            color: "#55524a",
            fontSize: "19px",
          }}
        >
          Free access information · tracked by FreeAI.today
        </div>
      </div>
    ),
    SOCIAL_IMAGE_SIZE,
  );
}

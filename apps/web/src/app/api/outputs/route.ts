import { NextResponse, type NextRequest } from "next/server";
import { InvalidStorageKeyError } from "@tbbe/storage";
import { services } from "@/lib/services";

export const dynamic = "force-dynamic";

/** Serves stored stage outputs (JSON) for viewing from the dashboard. */
export async function GET(request: NextRequest) {
  const key = request.nextUrl.searchParams.get("key") ?? "";
  if (!key.startsWith("episodes/") || !key.endsWith(".json")) {
    return NextResponse.json({ error: "Not a stage output" }, { status: 400 });
  }
  try {
    const text = await services().storage.getText(key);
    return new NextResponse(text, { headers: { "content-type": "application/json; charset=utf-8" } });
  } catch (err) {
    if (err instanceof InvalidStorageKeyError || (err as Error).name === "InvalidStorageKeyError") return NextResponse.json({ error: "Invalid key" }, { status: 400 });
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}

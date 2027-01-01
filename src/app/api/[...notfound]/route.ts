import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

function notFound() {
  return NextResponse.json({ error: "API route not found." }, { status: 404 });
}

export async function GET() { return notFound(); }
export async function POST() { return notFound(); }
export async function PUT() { return notFound(); }
export async function PATCH() { return notFound(); }
export async function DELETE() { return notFound(); }
export async function OPTIONS() { return notFound(); }
export async function HEAD() { return notFound(); }

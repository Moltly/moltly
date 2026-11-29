import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { Types } from "mongoose";
import { unlink } from "fs/promises";
import { authOptions } from "@/lib/auth-options";
import { connectMongoose } from "@/lib/mongoose";
import HealthEntry from "@/models/HealthEntry";
import Specimen from "@/models/Specimen";
import { deleteObject, isS3Configured } from "@/lib/s3";
import { localUploadPath, ownedS3Key } from "@/lib/upload-safety";

type RouteContext = {
  params: Promise<{ id?: string | string[] }>;
};

function ensureObjectId(id: string) {
  if (!Types.ObjectId.isValid(id)) {
    throw new Error("Invalid entry id.");
  }
  return new Types.ObjectId(id);
}

function assertId(raw: string | string[] | undefined) {
  const id = Array.isArray(raw) ? raw[0] : raw;
  if (!id) {
    throw new Error("Missing entry id.");
  }
  return id;
}

function toNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function toDate(value: unknown) {
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }
  return undefined;
}

function sanitizeString(value: unknown) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

export async function PATCH(request: Request, context: RouteContext) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const params = await context.params;
    const id = assertId(params.id);
    const updates = await request.json();

    await connectMongoose();
    const entry = await HealthEntry.findOne({ _id: ensureObjectId(id), userId: session.user.id });

    if (!entry) {
      return NextResponse.json({ error: "Entry not found." }, { status: 404 });
    }

    if ("specimen" in updates) {
      entry.specimen = sanitizeString(updates.specimen) ?? undefined;
    }

    if ("autoLinkSpecimen" in updates) {
      entry.manualSpecimen = updates.autoLinkSpecimen === false;
      if (updates.autoLinkSpecimen === false) {
        entry.specimenId = undefined;
        entry.detachedSpecimen = false;
      }
    }

    if ("specimenId" in updates) {
      if (typeof updates.specimenId === "string" && updates.specimenId.trim().length > 0) {
        if (!Types.ObjectId.isValid(updates.specimenId.trim())) {
          return NextResponse.json({ error: "Selected specimen could not be found." }, { status: 400 });
        }
        const specimen = await Specimen.findOne({ _id: ensureObjectId(updates.specimenId.trim()), userId: session.user.id });
        if (!specimen) {
          return NextResponse.json({ error: "Selected specimen could not be found." }, { status: 400 });
        }
        entry.specimenId = specimen._id;
        entry.specimen = specimen.name;
        entry.species = specimen.species ?? undefined;
        entry.detachedSpecimen = false;
        if (!("autoLinkSpecimen" in updates)) {
          entry.manualSpecimen = false;
        }
      } else if (updates.specimenId === null) {
        entry.specimenId = undefined;
        entry.manualSpecimen = true;
        entry.detachedSpecimen = false;
      }
    }

    if ("species" in updates) {
      entry.species = sanitizeString(updates.species) ?? undefined;
    }

    if ("date" in updates) {
      const nextDate = toDate(updates.date);
      if (nextDate) {
        entry.date = nextDate;
      }
    }

    if ("weight" in updates) {
      entry.weight = toNumber(updates.weight);
    }

    if ("weightUnit" in updates) {
      entry.weightUnit = updates.weightUnit === "oz" ? "oz" : "g";
    }

    if ("temperature" in updates) {
      entry.temperature = toNumber(updates.temperature);
    }

    if ("temperatureUnit" in updates) {
      if (updates.temperatureUnit === "C" || updates.temperatureUnit === "F") {
        entry.temperatureUnit = updates.temperatureUnit;
      } else if (updates.temperatureUnit === null) {
        entry.temperatureUnit = undefined;
      }
    }

    if ("humidity" in updates) {
      entry.humidity = toNumber(updates.humidity);
    }

    if ("condition" in updates) {
      const allowedConditions = new Set(["Stable", "Observation", "Critical"]);
      entry.condition = allowedConditions.has(updates.condition) ? updates.condition : entry.condition;
    }

    if ("behavior" in updates) {
      entry.behavior = sanitizeString(updates.behavior) ?? undefined;
    }

    if ("healthIssues" in updates) {
      entry.healthIssues = sanitizeString(updates.healthIssues) ?? undefined;
    }

    if ("treatment" in updates) {
      entry.treatment = sanitizeString(updates.treatment) ?? undefined;
    }

    if ("followUpDate" in updates) {
      entry.followUpDate = toDate(updates.followUpDate);
    }

    if ("notes" in updates) {
      entry.notes = sanitizeString(updates.notes) ?? undefined;
    }

    let removedAttachmentUrls: string[] = [];
    if (Array.isArray(updates.attachments)) {
      const prevUrls = (entry.attachments || []).map((a: any) => a.url).filter(Boolean);
      const nextUrls = (updates.attachments || []).map((a: any) => a.url).filter(Boolean);
      removedAttachmentUrls = prevUrls.filter((url: string) => !nextUrls.includes(url));
      entry.attachments = updates.attachments;
    }

    await entry.save();

    if (removedAttachmentUrls.length > 0) {
      const useS3 = isS3Configured();
      await Promise.all(
        removedAttachmentUrls.map(async (url) => {
          if (useS3) {
            const key = ownedS3Key(url, String(entry.userId));
            if (key) {
              try {
                await deleteObject(key);
              } catch {}
            }
          } else if (localUploadPath(url, String(entry.userId))) {
            const file = localUploadPath(url, String(entry.userId))!;
            try {
              await unlink(file);
            } catch {}
          }
        })
      );
    }

    return NextResponse.json({
      ...entry.toObject(),
      id: entry._id.toString(),
      userId: entry.userId.toString(),
      manualSpecimen: entry.manualSpecimen,
      detachedSpecimen: entry.detachedSpecimen,
      specimenId: entry.specimenId?.toString(),
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Unable to update health entry." }, { status: 500 });
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const params = await context.params;
    const id = assertId(params.id);

    await connectMongoose();
    const entry = await HealthEntry.findOneAndDelete({
      _id: ensureObjectId(id),
      userId: session.user.id
    });

    if (!entry) {
      return NextResponse.json({ error: "Entry not found." }, { status: 404 });
    }

    try {
      const urls: string[] = (entry.attachments || []).map((a: any) => a.url).filter(Boolean);
      const useS3 = isS3Configured();
      await Promise.all(
        urls.map(async (url) => {
          if (useS3) {
            const key = ownedS3Key(url, String(entry.userId));
            if (key) {
              try {
                await deleteObject(key);
              } catch {}
            }
          } else if (localUploadPath(url, String(entry.userId))) {
            const file = localUploadPath(url, String(entry.userId))!;
            try {
              await unlink(file);
            } catch {}
          }
        })
      );
    } catch {}

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Unable to delete health entry." }, { status: 500 });
  }
}

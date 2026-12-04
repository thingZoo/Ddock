import { DemoStudio } from "@/components/admin-content-review/DemoStudio";
import sample from "@/../content/demo/sample.json";
import type { PublishedContent } from "@/lib/admin-content-review/types";
export default function DemoAdminPage(){return <DemoStudio sample={sample as PublishedContent}/>;}

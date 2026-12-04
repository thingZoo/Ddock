import { DemoVideo } from "@/components/admin-content-review/DemoVideo";
export default async function DemoVideoPage({params}:{params:Promise<{videoId:string}>}){return <DemoVideo videoId={(await params).videoId}/>;}

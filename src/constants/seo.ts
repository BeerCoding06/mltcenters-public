export const SITE_URL = "https://www.mltcenters.com";
export const SITE_NAME = "KRUMAMCLUB English Therapy Workshop";
export const SITE_NAME_SHORT = "KRUMAMCLUB";
export const DEFAULT_OG_IMAGE = `${SITE_URL}/og-image.webp`;
export const DEFAULT_OG_IMAGE_ALT = "KRUMAMCLUB — ภาษาอังกฤษและจิตวิทยา";

export type Lang = "en" | "th";

export interface PageSeoConfig {
  title: Record<Lang, string>;
  description: Record<Lang, string>;
  keywords?: Record<Lang, string>;
  path: string;
  noindex?: boolean;
  ogImage?: string;
  ogImageAlt?: Record<Lang, string>;
  jsonLdType?: "WebPage" | "AboutPage" | "ContactPage" | "CollectionPage";
}

export const PAGE_SEO: Record<string, PageSeoConfig> = {
  "/": {
    path: "/",
    title: {
      th: "KRUMAMCLUB - ENGLISH THERAPY WORKSHOP | ภาษาอังกฤษและจิตวิทยา",
      en: "KRUMAMCLUB - ENGLISH THERAPY WORKSHOP | English & Psychology",
    },
    description: {
      th: "KRUMAMCLUB English Therapy Workshop เวิร์กช็อปภาษาอังกฤษและจิตวิทยา เรียนภาษาอังกฤษด้วย AI เกม 3D และกิจกรรมเชิงปฏิบัติการ ทัศนศึกษาต่างประเทศ ลงทะเบียนออนไลน์ได้เลย",
      en: "KRUMAMCLUB English Therapy Workshop — English & psychology workshops with AI chat, 3D games, and hands-on activities. Study-travel programs abroad. Register online today.",
    },
    keywords: {
      th: "เรียนภาษาอังกฤษ,เวิร์กช็อปภาษา,KRUMAMCLUB,เรียนภาษาด้วย AI,ทัศนศึกษาต่างประเทศ,เกมเรียนภาษาอังกฤษ",
      en: "language workshop,learn English Thailand,KRUMAMCLUB,AI language learning,study travel,English game",
    },
    ogImageAlt: {
      th: "เด็กและครูเรียนภาษาผ่านเทคโนโลยีที่ KRUMAMCLUB",
      en: "Students learning languages with technology at KRUMAMCLUB",
    },
  },
  "/about": {
    path: "/about",
    jsonLdType: "AboutPage",
    title: {
      th: "เกี่ยวกับเรา | KRUMAMCLUB — เวิร์กช็อปภาษาและเทคโนโลยี",
      en: "About Us | KRUMAMCLUB — Language & Technology Workshops",
    },
    description: {
      th: "ทำความรู้จัก KRUMAMCLUB เวิร์กช็อปที่ผสานการเรียนภาษากับ AI แอปเรียนภาษา เกมทีม และทักษะการนำเสนอดิจิทัล ในบรรยากาศสนุกและปลอดภัย",
      en: "Discover KRUMAMCLUB — workshops blending language learning with AI, language apps, team games, and digital presentation skills in a fun, supportive setting.",
    },
  },
  "/activities": {
    path: "/activities",
    jsonLdType: "CollectionPage",
    title: {
      th: "กิจกรรม | KRUMAMCLUB — ฝึกภาษาด้วย AI เกม และเทคโนโลยี",
      en: "Activities | KRUMAMCLUB — AI, Games & Tech Language Practice",
    },
    description: {
      th: "กิจกรรม KRUMAMCLUB: ฝึกสนทนาด้วย AI แอปเรียนภาษา เกมภาษาแบบทีม พรีเซนต์ดิจิทัล และเกมวิ่ง 3D ฝึกภาษาอังกฤษ — สนุกและได้ทักษะจริง",
      en: "KRUMAMCLUB activities: AI conversation practice, language apps, team games, digital presentations, and a 3D English runner game — fun and practical.",
    },
  },
  "/schedule": {
    path: "/schedule",
    title: {
      th: "กำหนดการ | KRUMAMCLUB — ทัศนศึกษาและเวิร์กช็อปภาษา",
      en: "Schedule | KRUMAMCLUB — Study Tours & Language Workshops",
    },
    description: {
      th: "ดูกำหนดการทัศนศึกษาต่างประเทศ สิงคโปร์ มาเลเซีย ญี่ปุ่น เกาหลี และเวิร์กช็อปภาษาที่โรงแรม KRUMAMCLUB — อัปเดตที่นั่งและรอบเรียนล่าสุด",
      en: "View KRUMAMCLUB study-travel programs (Singapore, Malaysia, Japan, Korea) and hotel workshops — latest dates and seat availability.",
    },
  },
  "/gallery": {
    path: "/gallery",
    jsonLdType: "CollectionPage",
    title: {
      th: "แกลเลอรี | KRUMAMCLUB — ภาพบรรยากาศกิจกรรม",
      en: "Gallery | KRUMAMCLUB — Workshop Moments & Photos",
    },
    description: {
      th: "ชมภาพบรรยากาศกิจกรรม KRUMAMCLUB เวิร์กช็อปภาษา ทัศนศึกษา และการเรียนรู้ด้วยเทคโนโลยีจากรุ่นก่อน — ภาพจริงจากคลาสและทริปต่างประเทศ",
      en: "Browse real photos from KRUMAMCLUB language workshops, study tours, and technology-enhanced classes — moments from our learners abroad.",
    },
  },
  "/register": {
    path: "/register",
    title: {
      th: "ลงทะเบียน | KRUMAMCLUB — สมัครเวิร์กช็อปภาษาออนไลน์",
      en: "Register | KRUMAMCLUB — Sign Up for Language Workshops",
    },
    description: {
      th: "ลงทะเบียนเข้าร่วมเวิร์กช็อป KRUMAMCLUB ออนไลน์ กรอกข้อมูลง่าย ๆ รับยืนยันทางอีเมล จองที่นั่งทัศนศึกษาและคอร์สภาษาได้ทันที",
      en: "Register online for KRUMAMCLUB workshops and study-travel programs. Quick sign-up, email confirmation, and instant seat reservation.",
    },
  },
  "/contact": {
    path: "/contact",
    jsonLdType: "ContactPage",
    title: {
      th: "ติดต่อเรา | KRUMAMCLUB — สอบถามเวิร์กช็อปและทัศนศึกษา",
      en: "Contact | KRUMAMCLUB — Ask About Workshops & Tours",
    },
    description: {
      th: "ติดต่อ KRUMAMCLUB โทร 094-852-1188 อีเมล mltcenterth@gmail.com สมุทรปราการ สอบถามกำหนดการ ราคา ทัศนศึกษา และการลงทะเบียนได้ทุกวัน",
      en: "Contact KRUMAMCLUB — phone 094-852-1188, email mltcenterth@gmail.com, Samut Prakan. Ask about schedules, tours, pricing, and registration.",
    },
  },
  "/assessment": {
    path: "/assessment",
    noindex: true,
    title: {
      th: "คุยภาษาอังกฤษกับ AI | KRUMAMCLUB",
      en: "Chat English with AI | KRUMAMCLUB",
    },
    description: {
      th: "ฝึกพูดภาษาอังกฤษกับ AI แบบสนทนาจริง เลือกสถานการณ์จำลอง ฟรีสำหรับผู้เรียน KRUMAMCLUB",
      en: "Practice English conversation with AI. Choose real-life scenarios. Free tool for KRUMAMCLUB learners.",
    },
  },
  "/assessment/dashboard": {
    path: "/assessment/dashboard",
    noindex: true,
    title: {
      th: "ผลประเมินภาษาอังกฤษ | KRUMAMCLUB",
      en: "English Assessment Results | KRUMAMCLUB",
    },
    description: {
      th: "ดูผลการประเมินภาษาอังกฤษจากการสนทนากับ AI",
      en: "View your English assessment results from AI conversation practice.",
    },
  },
};

export const SITEMAP_PATHS = [
  "/",
  "/about",
  "/activities",
  "/schedule",
  "/gallery",
  "/register",
  "/contact",
] as const;

export function getPageSeo(pathname: string, lang: Lang): PageSeoConfig | null {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  if (PAGE_SEO[normalized]) return PAGE_SEO[normalized];
  return null;
}

export function resolveSeoFields(config: PageSeoConfig, lang: Lang) {
  const canonical = `${SITE_URL}${config.path === "/" ? "/" : config.path}`;
  return {
    title: config.title[lang],
    description: config.description[lang],
    keywords: config.keywords?.[lang],
    canonical,
    ogImage: config.ogImage ?? DEFAULT_OG_IMAGE,
    ogImageAlt: config.ogImageAlt?.[lang] ?? DEFAULT_OG_IMAGE_ALT,
    noindex: config.noindex ?? false,
    path: config.path,
    jsonLdType: config.jsonLdType ?? "WebPage",
  };
}

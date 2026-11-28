import type { CategoryMeta, LearningPathGroup } from "@/lib/types";

export const THEME_STORAGE_KEY = "phb:theme:v1";

export const SITE_NAME = "Project-Based System Design Handbook";
export const SITE_TAGLINE =
  "Practice explaining, defending and evolving system designs for SDE interviews.";
export const SITE_DESCRIPTION =
  "25 project-based system design guides for fresher to 3-year SDE, backend and full-stack candidates. Read, close the file, and design it yourself.";
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"
).replace(/\/$/, "");

export const DISCLAIMER =
  "These guides are design exercises, not claims about projects you have built. In an interview, say clearly whether a design is an MVP you implemented, a production design you propose, or an optional large-scale improvement.";

export const CATEGORY_META: Record<string, CategoryMeta> = {
  "01_Classic_System_Design": {
    folder: "01_Classic_System_Design",
    title: "Classic System Design",
    number: "01",
    description: "Canonical interview problems and the core building blocks behind them.",
    topics: "URL Shortener, Rate Limiter, Chat, Notification System, File Storage, Ticket Booking",
    teaches: "Core building blocks and canonical interview problems",
  },
  "02_Backend_And_Distributed_Systems": {
    folder: "02_Backend_And_Distributed_Systems",
    title: "Backend & Distributed Systems",
    number: "02",
    description: "Load balancing, caching, queues, webhooks, payments and data growth.",
    topics: "Load Balancer, Caching, Job Queue, Webhook Service, Payment System, Database Scaling",
    teaches: "Backend infrastructure and correctness under concurrency",
  },
  "03_Real_Time_Systems": {
    folder: "03_Real_Time_Systems",
    title: "Real-Time Systems",
    number: "03",
    description: "Persistent connections, presence, ordering, fan-out and gap recovery.",
    topics: "WhatsApp Architecture, Collaborative Editor, Live Analytics, Notification Service",
    teaches: "WebSockets, SSE, ordering, fan-out and presence",
  },
  "04_AI_System_Design": {
    folder: "04_AI_System_Design",
    title: "AI System Design",
    number: "04",
    description: "LLM-native backends: retrieval, gateways, agents, vectors and evaluation.",
    topics: "RAG Pipeline, AI Model Gateway, AI Agent Platform, Vector Search, LLM Evaluation",
    teaches: "AI-native backend design with LLMs and embeddings",
  },
  "05_Scaling_And_Tradeoffs": {
    folder: "05_Scaling_And_Tradeoffs",
    title: "Scaling & Trade-offs",
    number: "05",
    description: "Cross-cutting evolution from one server to a resilient distributed system.",
    topics: "Single Server to Distributed, Database Scaling, Caching Strategies, HA & Fault Tolerance",
    teaches: "Cross-cutting scaling decisions and trade-offs",
  },
};

export const CATEGORY_FOLDERS = Object.keys(CATEGORY_META);

export const PREREQUISITES = [
  "HTTP/REST, status codes, cookies vs tokens, basic Nginx usage.",
  "One SQL database (PostgreSQL) and one key-value store (Redis); basic indexing and transactions.",
  "Node.js/Express or Python/FastAPI; async/await and event-loop basics.",
  "Docker basics; knowing what a process, container and queue are.",
  "Big-O notation; hash maps, B-trees and basic graph traversal.",
  "For the AI folder: what an embedding is and that an LLM call is a slow network call.",
];

export const PRACTICE_STEPS = [
  "Read the Problem Statement and Interview Expectations, then close the file.",
  "Spend 5 minutes writing requirements, assumptions and three clarifying questions yourself.",
  "Do the capacity arithmetic out loud — interviewers care about the reasoning, not the exact number.",
  "Draw the diagram from memory, then compare with the guide.",
  "Walk the Progressive Scaling Strategy stage by stage; say the bottleneck before naming the solution.",
  "Pick two failure scenarios and two follow-up questions and answer them without notes.",
  "Time yourself: 20–25 minutes for a full high-level design, 5 minutes for revision notes.",
];

export const CONVENTIONS = [
  {
    label: "[MVP]",
    description: "What you would actually ship first.",
    tone: "mvp",
  },
  {
    label: "[Production]",
    description: "The design you would propose for real traffic.",
    tone: "production",
  },
  {
    label: "[Large scale]",
    description: "Optional improvements for very large deployments.",
    tone: "large",
  },
] as const;

export const LEARNING_PATH_GROUPS: LearningPathGroup[] = [
  {
    name: "Foundation",
    description: "Start here: how one server becomes a system.",
    files: [
      "05_Scaling_And_Tradeoffs/Single_Server_To_Distributed.md",
      "02_Backend_And_Distributed_Systems/Load_Balancer.md",
      "02_Backend_And_Distributed_Systems/Caching_System.md",
      "02_Backend_And_Distributed_Systems/Database_Scaling.md",
    ],
  },
  {
    name: "Classic problems",
    description: "The interview staples, with the bottlenecks made explicit.",
    files: [
      "01_Classic_System_Design/URL_Shortener.md",
      "01_Classic_System_Design/Rate_Limiter.md",
      "01_Classic_System_Design/File_Storage.md",
      "01_Classic_System_Design/Ticket_Booking.md",
    ],
  },
  {
    name: "Async and real time",
    description: "Queues, webhooks, push delivery and persistent connections.",
    files: [
      "02_Backend_And_Distributed_Systems/Job_Queue.md",
      "02_Backend_And_Distributed_Systems/Webhook_Service.md",
      "01_Classic_System_Design/Notification_System.md",
      "03_Real_Time_Systems/WhatsApp_Architecture.md",
      "03_Real_Time_Systems/Live_Analytics.md",
    ],
  },
  {
    name: "Correctness and money",
    description: "Ordering, idempotency, concurrent edits and payments.",
    files: [
      "02_Backend_And_Distributed_Systems/Payment_System.md",
      "01_Classic_System_Design/Chat_Application.md",
      "03_Real_Time_Systems/Collaborative_Editor.md",
    ],
  },
  {
    name: "AI systems",
    description: "Retrieval, model gateways, agents and evaluation loops.",
    files: [
      "04_AI_System_Design/Vector_Search.md",
      "04_AI_System_Design/RAG_Pipeline.md",
      "04_AI_System_Design/AI_Model_Gateway.md",
      "04_AI_System_Design/AI_Agent_Platform.md",
      "04_AI_System_Design/LLM_Evaluation.md",
    ],
  },
  {
    name: "Advanced scaling",
    description: "Depth on caching, availability, data growth and real-time delivery.",
    files: [
      "05_Scaling_And_Tradeoffs/Caching_Strategies.md",
      "05_Scaling_And_Tradeoffs/High_Availability_And_Fault_Tolerance.md",
      "05_Scaling_And_Tradeoffs/Database_Scaling.md",
      "03_Real_Time_Systems/Notification_Service.md",
    ],
  },
];

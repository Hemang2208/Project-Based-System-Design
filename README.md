# Project-Based System Design Handbook

Interview preparation for **SDE, Backend Engineer and Full-Stack Developer** roles (Fresher to 3 years). The focus is explaining and defending an architecture in a real interview — not memorising buzzwords.

> These guides are **design exercises**, not claims about any project you have built. When you use one in an interview, say clearly whether it is an MVP you implemented, a production design you propose, or an optional large-scale improvement.

## Structure

| Directory                             | Topics                                                                                  | What it teaches                                          |
| ------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `01_Classic_System_Design/`           | URL Shortener, Rate Limiter, Chat, Notification System, File Storage, Ticket Booking    | Core building blocks and canonical interview problems    |
| `02_Backend_And_Distributed_Systems/` | Load Balancer, Caching, Job Queue, Webhook Service, Payment System, Database Scaling    | Backend infrastructure and correctness under concurrency |
| `03_Real_Time_Systems/`               | WhatsApp Architecture, Collaborative Editor, Live Analytics, Notification Service       | WebSockets, SSE, ordering, fan-out and presence          |
| `04_AI_System_Design/`                | RAG Pipeline, AI Model Gateway, AI Agent Platform, Vector Search, LLM Evaluation        | AI-native backend design with LLMs and embeddings        |
| `05_Scaling_And_Tradeoffs/`           | Single Server → Distributed, Database Scaling, Caching Strategies, HA & Fault Tolerance | Cross-cutting scaling decisions and trade-offs           |

## Every guide follows the same 16 sections

1. Problem Statement
2. Interview Expectations
3. Requirements and Assumptions
4. Capacity Estimation
5. API Design
6. Database Design
7. High-Level Architecture
8. Detailed Component Design
9. End-to-End Data Flow
10. Progressive Scaling Strategy
11. Failure Scenarios and Reliability
12. Security Considerations
13. Monitoring and Observability
14. Architecture Trade-offs
15. Interview Follow-up Questions
16. Quick Revision Notes

## Recommended learning order

**Foundation (do these first)**

1. [Single Server to Distributed](05_Scaling_And_Tradeoffs/Single_Server_To_Distributed.md)
2. [Load Balancer](02_Backend_And_Distributed_Systems/Load_Balancer.md)
3. [Caching System](02_Backend_And_Distributed_Systems/Caching_System.md)
4. [Database Scaling](02_Backend_And_Distributed_Systems/Database_Scaling.md)

**Classic problems** 5. [URL Shortener](01_Classic_System_Design/URL_Shortener.md) 6. [Rate Limiter](01_Classic_System_Design/Rate_Limiter.md) 7. [File Storage](01_Classic_System_Design/File_Storage.md) 8. [Ticket Booking](01_Classic_System_Design/Ticket_Booking.md)

**Async and real time** 9. [Job Queue](02_Backend_And_Distributed_Systems/Job_Queue.md) 10. [Webhook Service](02_Backend_And_Distributed_Systems/Webhook_Service.md) 11. [Notification System](01_Classic_System_Design/Notification_System.md) 12. [WhatsApp Architecture](03_Real_Time_Systems/WhatsApp_Architecture.md) 13. [Live Analytics](03_Real_Time_Systems/Live_Analytics.md)

**Correctness and money** 14. [Payment System](02_Backend_And_Distributed_Systems/Payment_System.md) 15. [Chat Application](01_Classic_System_Design/Chat_Application.md) 16. [Collaborative Editor](03_Real_Time_Systems/Collaborative_Editor.md)

**AI systems** 17. [Vector Search](04_AI_System_Design/Vector_Search.md) 18. [RAG Pipeline](04_AI_System_Design/RAG_Pipeline.md) 19. [AI Model Gateway](04_AI_System_Design/AI_Model_Gateway.md) 20. [AI Agent Platform](04_AI_System_Design/AI_Agent_Platform.md) 21. [LLM Evaluation](04_AI_System_Design/LLM_Evaluation.md)

**Advanced scaling** 22. [Caching Strategies](05_Scaling_And_Tradeoffs/Caching_Strategies.md) 23. [High Availability and Fault Tolerance](05_Scaling_And_Tradeoffs/High_Availability_And_Fault_Tolerance.md) 24. [Database Scaling (scaling track)](05_Scaling_And_Tradeoffs/Database_Scaling.md) 25. [Notification Service (real-time track)](03_Real_Time_Systems/Notification_Service.md)

## Prerequisites

- HTTP/REST, status codes, cookies vs tokens, basic Nginx usage.
- One SQL database (PostgreSQL) and one key-value store (Redis); basic indexing and transactions.
- Node.js/Express or Python/FastAPI; async/await and event-loop basics.
- Docker basics; knowing what a process, container and queue are.
- Big-O notation; hash maps, B-trees and basic graph traversal.
- For the AI folder: what an embedding is and that an LLM call is a slow network call.

## How to practise

1. Read the **Problem Statement** and **Interview Expectations**, then close the file.
2. Spend 5 minutes writing requirements, assumptions and three clarifying questions yourself.
3. Do the capacity arithmetic out loud — interviewers care about the reasoning, not the exact number.
4. Draw the diagram from memory, then compare with the guide.
5. Walk the **Progressive Scaling Strategy** stage by stage; for each stage say the bottleneck _before_ naming the solution.
6. Pick two failure scenarios and two follow-up questions and answer them without notes.
7. Time yourself: 20–25 minutes for a full high-level design, 5 minutes for revision notes.

## How to read the scaling stages

Every guide scales an MVP of ~50 users through 5,000 → 50,000 → 500,000 → 5,000,000 users. A technology is introduced **only when a measured bottleneck justifies it**. Look for the pattern:

`traffic estimate → bottleneck → specific change → new trade-off / cost`

If you cannot state the bottleneck, do not introduce the component. That single habit separates a strong interview answer from a buzzword list.

## Conventions

- **[MVP]** — what you would actually ship first.
- **[Production]** — the design you would propose for real traffic.
- **[Large scale]** — optional improvements for very large deployments.
- Cross-references use relative Markdown links, e.g. `[Caching System](02_Backend_And_Distributed_Systems/Caching_System.md)`.

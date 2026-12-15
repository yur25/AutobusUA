import { Controller, Get, NotFoundException, Post } from "@nestjs/common";
import { BUILD_COMMIT } from "./generated/build-info.js";
import { DatabaseService, type DatabasePerformanceMetrics } from "./common/database.service.js";

@Controller()
export class AppController {
    constructor(private readonly database: DatabaseService) {}

    @Get("health")
    getHealth(): { status: string } {
        return { status: "ok" };
    }

    @Get("version")
    getVersion(): { commit: string } {
        return { commit: BUILD_COMMIT };
    }

    @Get("performance/metrics")
    getPerformanceMetrics(): DatabasePerformanceMetrics {
        const metrics = this.database.getPerformanceMetrics();
        if (!metrics) throw new NotFoundException();
        return metrics;
    }

    @Post("performance/metrics/reset")
    resetPerformanceMetrics(): { status: string } {
        if (!this.database.resetPerformanceMetrics()) throw new NotFoundException();
        return { status: "ok" };
    }

    @Get("health/ready")
    async getReadiness(): Promise<{ status: string; storage: string }> {
        await this.database.checkReadiness();
        return {
            status: "ok",
            storage: "postgresql",
        };
    }
}

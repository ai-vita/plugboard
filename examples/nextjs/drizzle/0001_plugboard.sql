CREATE TABLE "pb_access_token" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"org_id" varchar(255) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"name" varchar(255) NOT NULL,
	"token_prefix" varchar(16) NOT NULL,
	"token_hash" char(64) NOT NULL,
	"expires_at" timestamp (3) with time zone,
	"last_used_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pb_connection" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"org_id" varchar(255) NOT NULL,
	"connector_id" varchar(32) NOT NULL,
	"owner_user_id" varchar(255),
	"owner_key" varchar(255) NOT NULL,
	"status" varchar(16) NOT NULL,
	"auth_type" varchar(16),
	"secrets" text,
	"expires_at" timestamp (3) with time zone,
	"account_label" varchar(255),
	"version" integer DEFAULT 0 NOT NULL,
	"credentials_version" integer DEFAULT 0 NOT NULL,
	"created_by" varchar(255) NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pb_connector" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"org_id" varchar(255) NOT NULL,
	"slug" varchar(24) NOT NULL,
	"title" varchar(255) NOT NULL,
	"description" text,
	"icon_url" text,
	"catalog_id" varchar(64),
	"source" varchar(16) NOT NULL,
	"url" text NOT NULL,
	"sharing" varchar(16) NOT NULL,
	"headers" jsonb,
	"policy" jsonb NOT NULL,
	"client" text,
	"tools" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" varchar(255) NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pb_skill" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"org_id" varchar(255) NOT NULL,
	"owner_user_id" varchar(255),
	"owner_key" varchar(255) NOT NULL,
	"name" varchar(64) NOT NULL,
	"description" varchar(1024) NOT NULL,
	"source" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"size_bytes" integer NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" varchar(255) NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pb_skill_file" (
	"skill_id" varchar(32) NOT NULL,
	"path" varchar(512) NOT NULL,
	"content" "bytea" NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "pb_skill_file_pk" PRIMARY KEY("skill_id","path")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "pb_access_token_hash_uq" ON "pb_access_token" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "pb_access_token_org_user_idx" ON "pb_access_token" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pb_connection_connector_owner_uq" ON "pb_connection" USING btree ("connector_id","owner_key");--> statement-breakpoint
CREATE INDEX "pb_connection_org_idx" ON "pb_connection" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pb_connector_org_slug_uq" ON "pb_connector" USING btree ("org_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "pb_skill_org_owner_name_uq" ON "pb_skill" USING btree ("org_id","owner_key","name");
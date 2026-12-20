<?php
declare(strict_types=1);

namespace Pindou;

use PDO;

final class Db
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo instanceof PDO) {
            return self::$pdo;
        }
        $pdo = new PDO('sqlite:' . App::config('db'), null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
        $pdo->query('PRAGMA journal_mode=WAL')->fetchColumn();
        $pdo->exec('PRAGMA foreign_keys=ON');
        $pdo->exec('PRAGMA busy_timeout=6000');
        self::migrate($pdo);
        self::$pdo = $pdo;
        return $pdo;
    }

    private static function migrate(PDO $pdo): void
    {
        $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    avatar_color TEXT NOT NULL DEFAULT '#D98E5F',
    avatar_emoji TEXT NOT NULL DEFAULT '🙂',
    bio TEXT NOT NULL DEFAULT '',
    quota_bytes INTEGER NOT NULL DEFAULT 104857600,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS patterns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '',
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    cells LONGTEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'private',
    collab_enabled INTEGER NOT NULL DEFAULT 1,
    collab_token TEXT NOT NULL,
    cover_name TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    likes INTEGER NOT NULL DEFAULT 0,
    views INTEGER NOT NULL DEFAULT 0,
    forks INTEGER NOT NULL DEFAULT 0,
    beads INTEGER NOT NULL DEFAULT 0,
    colors_count INTEGER NOT NULL DEFAULT 0,
    source_upload_id INTEGER,
    fork_of INTEGER,
    auto_filled INTEGER NOT NULL DEFAULT 0,
    auto_fill_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    published_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_patterns_user ON patterns(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_patterns_public ON patterns(visibility, likes DESC);
CREATE INDEX IF NOT EXISTS idx_patterns_published ON patterns(visibility, published_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_patterns_cover ON patterns(cover_name);

CREATE TABLE IF NOT EXISTS pattern_ops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pattern_id INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    op_id TEXT NOT NULL,
    actor_id TEXT NOT NULL DEFAULT '',
    actor_name TEXT NOT NULL DEFAULT '',
    actor_color TEXT NOT NULL DEFAULT '',
    client_id TEXT NOT NULL DEFAULT '',
    ops_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(pattern_id, op_id)
);
CREATE INDEX IF NOT EXISTS idx_ops_pattern_rev ON pattern_ops(pattern_id, revision);

CREATE TABLE IF NOT EXISTS pattern_likes (
    pattern_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (pattern_id, user_id)
);

CREATE TABLE IF NOT EXISTS collab_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pattern_id INTEGER NOT NULL,
    user_id INTEGER,
    sender_name TEXT NOT NULL,
    sender_color TEXT NOT NULL DEFAULT '#8FA36B',
    body TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'user',
    client_id TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_pattern ON collab_messages(pattern_id, id);

CREATE TABLE IF NOT EXISTS uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    actor_name TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT '',
    target_id TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS friendships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requester_id INTEGER NOT NULL,
    addressee_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    message TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(requester_id, addressee_id)
);
CREATE INDEX IF NOT EXISTS idx_friends_addressee ON friendships(addressee_id, status);
CREATE INDEX IF NOT EXISTS idx_friends_requester ON friendships(requester_id, status);

CREATE TABLE IF NOT EXISTS direct_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id INTEGER NOT NULL,
    to_id INTEGER NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'text',
    meta_json TEXT NOT NULL DEFAULT '',
    read_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dm_pair ON direct_messages(from_id, to_id, id);
CREATE INDEX IF NOT EXISTS idx_dm_to ON direct_messages(to_id, read_at);

CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    actor_id INTEGER,
    payload_json TEXT NOT NULL DEFAULT '',
    read_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notify_user ON notifications(user_id, read_at, id);

CREATE TABLE IF NOT EXISTS room_controls (
    pattern_id INTEGER NOT NULL,
    actor_key TEXT NOT NULL,
    muted INTEGER NOT NULL DEFAULT 0,
    banned_until INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (pattern_id, actor_key)
);

CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    tone TEXT NOT NULL DEFAULT 'info',
    pinned INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(active, pinned DESC, id DESC);

CREATE TABLE IF NOT EXISTS room_notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pattern_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'leave',
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    actor_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_notices_pattern ON room_notices(pattern_id, id DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
    bucket TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0,
    reset_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits(reset_at);

CREATE TABLE IF NOT EXISTS room_presence (
    pattern_id INTEGER NOT NULL,
    client_id TEXT NOT NULL,
    actor_key TEXT NOT NULL DEFAULT '',
    user_id INTEGER,
    last_seen INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (pattern_id, client_id)
);
CREATE INDEX IF NOT EXISTS idx_room_presence_seen ON room_presence(pattern_id, last_seen);
SQL);

        // 增量迁移：老版本数据库补齐账号角色、状态、头像、主题等字段
        self::ensureColumn($pdo, 'users', 'role', "TEXT NOT NULL DEFAULT 'user'");
        self::ensureColumn($pdo, 'users', 'status', "TEXT NOT NULL DEFAULT 'active'");
        self::ensureColumn($pdo, 'users', 'avatar_image', "TEXT NOT NULL DEFAULT ''");
        self::ensureColumn($pdo, 'users', 'theme_json', "TEXT NOT NULL DEFAULT ''");
        self::ensureColumn($pdo, 'users', 'last_login_at', 'INTEGER');
        self::ensureColumn($pdo, 'patterns', 'cell_style', "TEXT NOT NULL DEFAULT 'bead'");
        self::ensureColumn($pdo, 'patterns', 'room_password_hash', "TEXT NOT NULL DEFAULT ''");
        self::ensureColumn($pdo, 'patterns', 'collab_frozen', 'INTEGER NOT NULL DEFAULT 0');
        self::ensureColumn($pdo, 'patterns', 'owner_away', 'INTEGER NOT NULL DEFAULT 0');
        self::ensureColumn($pdo, 'patterns', 'owner_away_at', 'INTEGER NOT NULL DEFAULT 0');
        // 一键完成（作弊补全）：一旦启用永久标记，纯手工成就随之锁定
        self::ensureColumn($pdo, 'patterns', 'auto_filled', 'INTEGER NOT NULL DEFAULT 0');
        self::ensureColumn($pdo, 'patterns', 'auto_fill_at', 'INTEGER NOT NULL DEFAULT 0');
        // 云拼豆填色进度：base64 位图（每格 1 bit，1=已填/已拼，0=仍显示图纸引导层）
        self::ensureColumn($pdo, 'patterns', 'progress', "TEXT NOT NULL DEFAULT ''");
        self::ensureColumn($pdo, 'patterns', 'progress_rev', 'INTEGER NOT NULL DEFAULT 0');
        self::ensureColumn($pdo, 'patterns', 'bead_colors', "TEXT NOT NULL DEFAULT ''");
        self::ensureColumn($pdo, 'collab_messages', 'sender_avatar', "TEXT NOT NULL DEFAULT ''");
        self::ensureColumn($pdo, 'users', 'ban_reason', "TEXT NOT NULL DEFAULT ''");
        self::ensureColumn($pdo, 'users', 'banned_until', 'INTEGER NOT NULL DEFAULT 0');
        self::ensureColumn($pdo, 'room_controls', 'actor_name', "TEXT NOT NULL DEFAULT ''");
        self::ensureColumn($pdo, 'room_controls', 'reason', "TEXT NOT NULL DEFAULT ''");

        // 用户目录命名升级：storage/users/{id} → {用户名}_{id}_{注册时间}（一次性，写入 storage/.userdirs_v2 标记）
        App::migrateUserDirs($pdo);

        $lock = App::installedLock();
        $users = (int) $pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
        if (!is_file($lock)) {
            if ($users > 0) {
                // 老版本升级：数据库里已经有账号，视为已安装，直接补上安装完成标记
                self::writeInstallLock($pdo);
            } else {
                // 全新站点：不自动灌演示数据，交给 /install 安装向导创建管理员
                return;
            }
        }
        if ($users === 0) {
            // 已安装但数据被清空：补回演示数据，避免站点变成空壳
            Seed::run($pdo);
        }

        // 确保站点至少有一位管理员：首次升级时把演示账号设为管理员
        $admins = (int) $pdo->query("SELECT COUNT(*) FROM users WHERE role = 'admin'")->fetchColumn();
        if ($admins === 0) {
            $pdo->exec("UPDATE users SET role = 'admin' WHERE id = (SELECT id FROM users ORDER BY CASE WHEN username = 'demo' THEN 0 ELSE 1 END, id LIMIT 1)");
        }
    }

    public static function writeInstallLock(PDO $pdo, string $adminName = ''): void
    {
        $lock = App::installedLock();
        $payload = [
            'installed_at' => date('c'),
            'admin' => $adminName,
            'php' => PHP_VERSION,
        ];
        @file_put_contents($lock, json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX);
    }

    private static function ensureColumn(PDO $pdo, string $table, string $column, string $definition): void
    {
        $cols = $pdo->query('PRAGMA table_info(' . $table . ')')->fetchAll(PDO::FETCH_COLUMN, 1);
        if (!in_array($column, $cols, true)) {
            $pdo->exec('ALTER TABLE ' . $table . ' ADD COLUMN ' . $column . ' ' . $definition);
        }
    }

    public static function one(string $sql, array $params = []): ?array
    {
        $stmt = self::pdo()->prepare($sql);
        $stmt->execute($params);
        $row = $stmt->fetch();
        return $row === false ? null : $row;
    }

    public static function all(string $sql, array $params = []): array
    {
        $stmt = self::pdo()->prepare($sql);
        $stmt->execute($params);
        return $stmt->fetchAll();
    }

    public static function run(string $sql, array $params = []): int
    {
        $stmt = self::pdo()->prepare($sql);
        $stmt->execute($params);
        return $stmt->rowCount();
    }

    public static function lastId(): int
    {
        return (int) self::pdo()->lastInsertId();
    }
}

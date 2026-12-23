import { Throttle } from '@nestjs/throttler';
import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Put,
  Delete,
  UseGuards,
  Request,
} from '@nestjs/common';
import { ProblemsService } from './problems.service';
import { CreateProblemDto } from './dto/create-problem.dto';
import { UpdateProblemDto } from './dto/update-problem.dto';
import { AuthGuard } from '@nestjs/passport';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '@prisma/client';

@Controller('problems')
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class ProblemsController {
  constructor(private readonly problemsService: ProblemsService) {}

  // POST: Chỉ INSTRUCTOR
  @Post()
  @Roles(Role.INSTRUCTOR)
  // Nhập hàng loạt đề (ProblemImportModal) gửi nhiều request liên tiếp; giới hạn chung 300/phút quá chặt
  @Throttle({ default: { limit: 2000, ttl: 60_000 } })
  create(@Body() createProblemDto: CreateProblemDto) {
    return this.problemsService.create(createProblemDto);
  }

  // GET ALL: Mọi User đã login
  @Get()
  findAll(@Request() req: { user: { userId: string; role: Role } }) {
    return this.problemsService.findAll(req.user.userId, req.user.role);
  }

  // GET ONE: Mọi User đã login
  @Get(':id')
  findOne(
    @Param('id') id: string,
    @Request() req: { user: { userId: string; role: Role } },
  ) {
    return this.problemsService.findOne(id, req.user.userId, req.user.role);
  }

  // PUT: Chỉ INSTRUCTOR
  @Put(':id')
  @Roles(Role.INSTRUCTOR)
  update(@Param('id') id: string, @Body() updateProblemDto: UpdateProblemDto) {
    return this.problemsService.update(id, updateProblemDto);
  }

  // DELETE: Chỉ INSTRUCTOR
  @Delete(':id')
  @Roles(Role.INSTRUCTOR)
  remove(@Param('id') id: string) {
    return this.problemsService.remove(id);
  }
}